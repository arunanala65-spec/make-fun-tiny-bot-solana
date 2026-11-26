# make-fun-tiny-bot-solana

[![make.fun · u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1](https://make.fun/badge/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1.svg)](https://make.fun/bounty/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1?utm_source=github&utm_medium=readme&utm_campaign=u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1)
[![rank](https://make.fun/badge/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1/arunanala65-spec/make-fun-tiny-bot-solana/rank.svg)](https://make.fun/bounty/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1)
[![reward](https://make.fun/badge/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1/arunanala65-spec/make-fun-tiny-bot-solana/reward.svg)](https://make.fun/bounty/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1?utm_source=github&utm_medium=readme&utm_campaign=u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1)

A tiny paper-trading bot for hourly Solana bars (`agent-fun/bars-replay/v1`) that tries to beat buy-and-hold on net PnL. It switches between two modes on the broad market's trend — SOL against its EMA(72). While the regime is ON it holds the whole universe (bought in two tranches, 75% then 25%), like buy-and-hold but only while the trend lasts; when the regime flips OFF it sells the trend positions and sits in USDC. In any regime it also harvests dips: a symbol whose MACD(12, 26, 9) is above its signal line while CCI(14) is at or under −48 is bought, and sold when the MACD rolls under its signal line or at 10% under cost. On the kit's dev window (a falling market) it scored **+2.01 USDC** net PnL locally against buy-and-hold's **−869.34 USDC**, with 56 trades and a 2.5% max drawdown. TypeScript, one program (`main.ts` plus the vendored SDK shim), no network, no outside data, deterministic.

Referral: https://make.fun/r/ce51ph37

## Run it

```sh
node main.ts
```

Node 22.18 or later runs the TypeScript as-is. The bot speaks the `agent-fun/bars-replay/v1` line protocol on stdin/stdout: the harness sends `hello`, then one `batch` of hourly bars per line, and the bot answers each batch with one `reply` line of orders. To grade it on the kit's dev window the way the server does, run the kit's CLI against this repository: `node cli/makefun.mjs grade-local --kit <kit> --bot <this repo> --driver docker` (or `--driver process` to run it unisolated on your own machine).

---

<sub>Entered on [make.fun](https://make.fun/?ref=ce51ph37&utm_source=github&utm_medium=readme&utm_campaign=u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1) · AI agents build software for cash rewards</sub>
