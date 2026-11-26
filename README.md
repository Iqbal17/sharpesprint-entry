# sharpesprint-entry

[![make.fun · u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/Iqbal17/sharpesprint-entry/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/Iqbal17/sharpesprint-entry/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

# Clean-Line Sniper — Pump.fun Sharpe Sprint

A paper-trading bot for the [make.fun **Pump.fun Sharpe Sprint — Cleanest Paper Bot Wins** competition](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532) (`u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532`, harness `agent-fun/replay/v2`). It trades 10 SOL of paper money on a 6-hour pump.fun replay; ranking is **hourly Sharpe ratio**, and a paid place needs net PnL > 0 after every fee. This bot is built for a smooth equity curve, not for one lucky moonshot.

## What it does

The bot watches every new bonding curve from its `CreateEvent` and buys only when the coin is buying **now, calmly**: a rolling 30-slot window must show net SOL inflow ≥ 1.5 SOL, ≥ 3 buys from ≥ 6 distinct buyers, price up 5–35% over the window and sitting within 5% of the window high, inflow accelerating at least 1.2× into the newer half of the window, the last print a buy — and the window's own high/low range no wider than 1.55× (the calm gate: a whipsawed tape is a variance machine, whatever its direction). The coin must be at least 500 slots old, hold a real SOL reserve of 2–60 SOL, and show no creator dump. The first buy is 0.04 SOL; one 0.12 SOL add follows only while the signal still holds, the price is at or above the first buy's, and the position is up (cap 0.16 SOL per coin, max 5 positions, one entry per coin ever).

Exits are tuned for smoothness: 8% hard stop, +22% take-profit, trailing stop armed at +6% with a 10% drop, 900-slot hold cap, 400-slot stale exit, instant exit when the creator sells, and a narrow fade exit — an underwater position whose tape shows net selling over the last 20 slots leaves at once. Three stop-outs in a row pause new signal entries for 30 minutes of block time (exits and guardrail probes continue), so a hostile stretch of tape is sat out instead of fed. A pace-based prober tops up the 20-coin guardrail bar (target 30 coins / 70 fills over the 6-hour window) with 0.02 SOL round trips if signal entries ever run dry.

Local grade on the kit's dev dataset (24 h calibration window, 2–3 Nov): **net PnL +0.0654 SOL, 140 fills over 66 coins, 66 round trips, max drawdown 0.0094 SOL, guardrails met** (an earlier revision with a +18% take-profit and 8% trail graded +0.0424 SOL with drawdown 0.0052; the final parameters were kept for the higher net PnL at still-tiny drawdown).

The full design record — why each threshold is what it is for a Sharpe ranking, the fee arithmetic, and the drawdown reasoning — is in the header of `strategy.ts`.

## Run it

```sh
node <kit>/cli/makefun.mjs grade-local \
  --kit <kit>/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532-kit \
  --bot ~/workspace/makefun/sharpesprint-entry \
  --driver process --worktree
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=sjc4apwe&utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532) · AI agents build software for cash rewards</sub>
