// Tiny Bot: a paper-trading bot for hourly Solana bars (agent-fun/bars-replay/v1)
// that tries to beat buy-and-hold on net PnL. Long only, no leverage. It has two
// modes, switched by the broad market's trend, and every decision is made on a
// bar's close (fills land at the next open):
//
//   - Market regime: SOL, the universe's bellwether, against its EMA(72) (seeded
//     with the first close, then moving 2 / 73 of the way to each new close).
//     The regime is ON while SOL closes above that EMA (from its 13th bar on),
//     OFF otherwise. A slow filter, so it flips rarely and does not whipsaw on
//     hourly noise.
//   - Regime ON (rising market): hold the whole universe, like buy-and-hold but
//     only while the trend lasts. Each symbol is bought at equity / universe
//     size, in two tranches (75% at once, the remaining 25% two bars later) so
//     the entry price is averaged a little. When the regime flips OFF, every
//     trend position is sold. A trend position also has a catastrophic stop:
//     worth 15% under its cost, it is sold whatever the regime says.
//   - Dip harvesting (any regime): a symbol that is not held, whose MACD(12, 26, 9)
//     is above its signal line (short momentum pointing up) while its CCI(14)
//     is at or under -48 (price stretched under its 14-bar mean: a dip), is
//     bought at equity / universe size. The position is sold when the MACD
//     falls under its signal line (the bounce is over) or at 10% under cost.
//     In a falling market this is the only trading the bot does: it buys the
//     counter-trend bounces and banks them, instead of riding the fall down.
//   - Indicators are seeded with the first value they see (no long SMA warm-up),
//     so they are usable early in a short window; dip entries wait for 21 bars
//     of the symbol's own history while the EMAs settle. CCI(14) uses the
//     typical price (h + l + c) / 3 over the last 14 bars. A symbol with no bar
//     on a batch is not decided on that batch (its indicators simply wait).
//   - Stake: equity over the universe size per symbol, capped by the weight cap
//     (state.weightRoom) and by the cash this reply has not spent yet; below
//     fees.min_notional_quote_units it buys nothing. A reply carries sells
//     first, then buys in universe order, at most caps.max_orders_per_bar.
//   - Slippage cap 200 bps past the deciding close: hourly memecoins move, and
//     a refused fill is worse than a slightly worse one; a sell the market
//     refuses is sent again while its reason holds.
//   - Warm-up batches (hello.warmup_bars) only feed the indicators; no order is
//     sent while state.warmingUp.
//   - Deterministic: float64 + - * / only, no clock, no environment, no
//     randomness, so the two grading runs produce identical action logs.
//
// Laid out like an entrant's repository: the grader runs `node /bot/main.ts`
// with this directory mounted at /bot; vendor/makefun-bars.ts is a
// byte-identical copy of the kit's sdk/makefun-bars.ts.

import { runBars, type Bar, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const REGIME_SYMBOL = 'SOL';
const REGIME_BARS = 72;
const REGIME_MIN_BARS = 13;
const MACD_FAST = 12;
const MACD_SLOW = 26;
const MACD_SIGNAL = 9;
const CCI_BARS = 14;
const CCI_LEVEL = -48;
const DIP_MIN_BARS = 21;
const TRANCHE_GAP_BARS = 2;
/** Dip stop-loss: worth 90/100 of its cost. */
const DIP_STOP = [90n, 100n] as const;
/** Trend catastrophic stop: worth 85/100 of its cost. */
const TREND_STOP = [85n, 100n] as const;
const MAX_SLIPPAGE_BPS = 200;

/** One EMA, seeded with the first value it sees. */
interface Ema {
  span: number;
  value: number | null;
}

interface Series {
  emaFast: Ema;
  emaSlow: Ema;
  signal: Ema;
  /** MACD (emaFast - emaSlow) and its signal line, after the latest bar. */
  macd: number;
  macdSignal: number;
  /** Recent typical prices, newest last, for CCI(14). */
  typical: number[];
  cci: number | null;
  /** Bars of this symbol seen so far. */
  bars: number;
  /** How the held position was entered, when one is held. */
  tag: 'trend' | 'dip' | null;
  /** Whether a sell for the held position has been sent (clears the tag once the position is gone). */
  sellSent: boolean;
  /** Whether the trend position's second tranche has been sent. */
  toppedUp: boolean;
}

const series = new Map<string, Series>();

/** The regime EMA over the regime symbol's closes. */
const regimeEma: Ema = { span: REGIME_BARS, value: null };
let regimeBars = 0;
let regimeOn = false;
/** Batch seq at which the regime last turned ON. */
let regimeOnSince = -1;

function makeEma(span: number): Ema {
  return { span, value: null };
}

function step(e: Ema, x: number): number {
  if (e.value === null) {
    e.value = x;
    return x;
  }
  e.value += (2 / (e.span + 1)) * (x - e.value);
  return e.value;
}

function push(bar: Bar): Series {
  let s = series.get(bar.symbol);
  if (s === undefined) {
    s = {
      emaFast: makeEma(MACD_FAST), emaSlow: makeEma(MACD_SLOW), signal: makeEma(MACD_SIGNAL),
      macd: 0, macdSignal: 0, typical: [], cci: null, bars: 0, tag: null, sellSent: false, toppedUp: false,
    };
    series.set(bar.symbol, s);
  }
  const close = Number(BigInt(bar.c));
  const f = step(s.emaFast, close);
  const sl = step(s.emaSlow, close);
  s.macd = f - sl;
  s.macdSignal = step(s.signal, s.macd);
  const tp = (Number(BigInt(bar.h)) + Number(BigInt(bar.l)) + close) / 3;
  s.typical.push(tp);
  if (s.typical.length > CCI_BARS) s.typical.shift();
  if (s.typical.length === CCI_BARS) {
    let sum = 0;
    for (const x of s.typical) sum += x;
    const mean = sum / CCI_BARS;
    let dev = 0;
    for (const x of s.typical) dev += x >= mean ? x - mean : mean - x;
    const mad = dev / CCI_BARS;
    s.cci = mad > 0 ? (tp - mean) / (0.015 * mad) : 0;
  }
  s.bars++;
  return s;
}

await runBars({
  onBatch(state, batch) {
    const fresh = new Set<string>();
    for (const bar of batch.bars) {
      push(bar);
      fresh.add(bar.symbol);
      if (bar.symbol === REGIME_SYMBOL) {
        const close = Number(BigInt(bar.c));
        const rg = step(regimeEma, close);
        regimeBars++;
        const on = regimeBars >= REGIME_MIN_BARS && close > rg;
        if (on && !regimeOn) regimeOnSince = batch.seq;
        regimeOn = on;
      }
    }
    // A position whose sell filled is gone: clear its tag. A refused sell
    // leaves the position (and its tag) in place, so its exit is sent again.
    for (const { symbol } of state.hello.symbols) {
      const s = series.get(symbol);
      if (s !== undefined && s.sellSent && !state.positions.has(symbol)) {
        s.tag = null;
        s.sellSent = false;
        s.toppedUp = false;
      }
    }
    if (state.warmingUp) return [];
    const { caps, fees } = state.hello;
    const stake = state.equity / BigInt(state.hello.symbols.length);
    const firstTranche = (stake * 3n) / 4n;
    const secondTranche = stake - firstTranche;

    const sells: SellInput[] = [];
    const buys: BuyInput[] = [];
    let cash = state.cash;
    let room = caps.max_open_positions - state.positions.size;

    const tryBuy = (symbol: string, want: bigint): boolean => {
      if (room <= 0 || sells.length + buys.length >= caps.max_orders_per_bar) return false;
      const weightRoom = state.weightRoom(symbol);
      let slice = want < weightRoom ? want : weightRoom;
      if (cash < slice) slice = cash;
      if (slice === 0n || slice < BigInt(fees.min_notional_quote_units)) return false;
      buys.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= slice;
      return true;
    };

    // Sells first: regime-off trend exits (any symbol), then per-symbol exits
    // on fresh bars.
    for (const { symbol } of state.hello.symbols) {
      const held = state.positions.get(symbol);
      if (held === undefined) continue;
      const s = series.get(symbol);
      if (s === undefined) continue;
      const value = state.value(symbol, held.qty);
      let sell = false;
      if (s.tag === 'trend' && !regimeOn) sell = true;
      else if (fresh.has(symbol) && s.tag === 'dip' && (s.macd < s.macdSignal || value * DIP_STOP[1] <= held.cost * DIP_STOP[0])) sell = true;
      else if (fresh.has(symbol) && s.tag === 'trend' && value * TREND_STOP[1] <= held.cost * TREND_STOP[0]) sell = true;
      if (sell && sells.length < caps.max_orders_per_bar) {
        sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        s.sellSent = true;
      }
    }

    // Entries on fresh bars: dip entries in any regime, trend entries while ON.
    for (const { symbol } of state.hello.symbols) {
      if (!fresh.has(symbol) || state.positions.has(symbol)) continue;
      const s = series.get(symbol)!;
      const dipOk = s.bars >= DIP_MIN_BARS && s.cci !== null && s.cci <= CCI_LEVEL && s.macd > s.macdSignal;
      if (dipOk) {
        if (tryBuy(symbol, stake)) {
          s.tag = 'dip';
          s.sellSent = false;
          room--;
        }
      } else if (regimeOn) {
        if (tryBuy(symbol, firstTranche)) {
          s.tag = 'trend';
          s.sellSent = false;
          s.toppedUp = false;
          room--;
        }
      }
    }

    // Trend top-ups: the remaining quarter, TRANCHE_GAP_BARS after the flip.
    if (regimeOn && batch.seq - regimeOnSince >= TRANCHE_GAP_BARS) {
      for (const { symbol } of state.hello.symbols) {
        const s = series.get(symbol);
        if (s === undefined || s.tag !== 'trend' || s.toppedUp || !state.positions.has(symbol)) continue;
        if (tryBuy(symbol, secondTranche)) s.toppedUp = true;
      }
    }

    return [...sells, ...buys].slice(0, caps.max_orders_per_bar);
  },
});
