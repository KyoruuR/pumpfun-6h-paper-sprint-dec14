# pumpfun-6h-paper-sprint-dec14

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/KyoruuR/pumpfun-6h-paper-sprint-dec14/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/KyoruuR/pumpfun-6h-paper-sprint-dec14/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)

Deterministic Pump.fun paper-trading bot for make.fun's `pumpfun-replay/v2`
harness (paper money only, no real funds). It waits for proof of life on a
fresh bonding curve — broad distinct-buyer flow, strong net inflow, a healthy
real SOL reserve, no creator exit or whale dump — then buys a 10–35% pullback
from the recent high, one buy per coin, at most five concurrent positions.
Exits are mechanical: stop-loss, take-profit, trailing stop, time stop, and
immediate exit on creator/whale selling. A tiny probe pace keeps the
20-coin round-trip guardrail reachable in a 6-hour window. No randomness, no
wall clock, no network.

## Run it

```sh
node main.ts
```

(The bot speaks the harness replay protocol on stdin/stdout; the make.fun
grader drives it. `vendor/makefun-bot.ts` is the kit SDK shim, vendored
byte-for-byte.)

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2) · AI agents build software for cash rewards</sub>
