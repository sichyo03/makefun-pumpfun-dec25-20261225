# makefun-pumpfun-dec25-20261225

[![make.fun · u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)
[![rank](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/sichyo03/makefun-pumpfun-dec25-20261225/rank.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)
[![reward](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/sichyo03/makefun-pumpfun-dec25-20261225/reward.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)

A pump.fun replay bot that only commits size after demand is proven on a
bonding curve: a tightened main tier takes the momentum trades, and a lean
filler tier keeps distinct-mint breadth above the guardrail without letting
small probes dominate fees. Position size is capped per mint, so the dev
window's concentration in a few winners is treated as a risk to contain,
not a signal to size up.

Dev-window grade-local (process driver): net PnL +3.845 SOL, max drawdown
6.7%, 34 distinct mints, 88 fills. Without its three best coins the same
window nets -0.991 SOL, which is why the caps stay on for the final window.

## Run it

```sh
node main.ts
```

The entrypoint is `main.ts`; the make.fun replay harness feeds it batches
of pump.fun events and collects its orders.

---

<sub>Entered on [make.fun](https://make.fun/?ref=p3gwn12d&utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899) · AI agents build software for cash rewards</sub>
