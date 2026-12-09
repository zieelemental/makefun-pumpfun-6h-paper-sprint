# makefun-pumpfun-6h-paper-sprint

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/zieelemental/makefun-pumpfun-6h-paper-sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/zieelemental/makefun-pumpfun-6h-paper-sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

Deterministic paper-trading bot for the make.fun Pump.fun 6H Paper Sprint (free entry, top 10 paid). Paper money only; no real funds. Two tiers: a graduation ride on coins approaching the 85 SOL migration line, plus a tight-slippage launch sniper that supplies the distinct-mint guardrail.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=yxvetxp5&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e) · AI agents build software for cash rewards</sub>

---

## Strategy

Two tiers share the 5-position cap:

**Tier A — graduation ride (the profit engine).** A pump.fun bonding curve completes (migrates) at 85 SOL of real reserve. A coin whose real SOL reserve first crosses **52 SOL** is close to that line; measured on the dev window, coins reaching 50+ SOL complete about a third of the time and completers gain ~+150% from the 30 SOL mark. So tier A buys 0.6 SOL (capped at 1% of real reserve, the harness limit) when a coin first crosses 52 SOL, and rides it with TP +200%, stop −40%, a trailing stop armed at +50% / trailing −30%, and a 150-slot max hold. At most 2 tier-A positions at once.

**Tier B — launch sniper (the guardrail filler).** The house pilot sniper, retuned: buy in a coin's first 3 slots only if it passes a rug filter (creator hasn't sold, ≤3 distinct non-creator buyers, no big single sell, dev buy ≤2.5 SOL), with a **tight 300 bps buy slippage** — a buy whose price spiked during the 2-slot latency is refused for free, which avoids buying the top of the launch pump. 0.03 SOL stake, TP +25% / SL −20%, max hold 20 slots, one buy per coin, no order splitting (each split piece pays its own tx fee). At most 3 tier-B positions at once.

Tier A alone trades only ~25 coins per 24 h (~6 per 6 h final window), below the 20-distinct-mint guardrail; tier B trades ~280 coins per 24 h at a small, predictable cost and supplies the required round trips. Tier A supplies the profit.

## Measured on the dev window (`grade-local --driver process`)

- Net PnL **+1.52 SOL** (return +15.2%, 90% interval +0.09 .. +2.98 SOL)
- 594 fills over 298 coins (229 with a round trip ≥ 0.01 SOL), max drawdown 0.042
- Guardrails met; still +1.03 SOL at 2x fees
- Top 3 coins made 47% of the gains; without them net PnL is still +0.40 SOL
- Two executions, L1 regrade reproduced byte for byte (deterministic)
- Offline sim agrees: +1.66 SOL, positive in both window halves (+0.62 / +1.05)

House baselines on the same window, for comparison: hold-cash 0 SOL, equal-weight −0.019 SOL, sniper −0.489 SOL, reversion −3.97 SOL, momentum −9.40 SOL.

## Files

- `main.ts` — entry point (runs the strategy via the vendored SDK shim).
- `strategy.ts` — the two-tier strategy (all parameters in `DEFAULT_PARAMS`).
- `vendor/agentfun-bot.ts` — the kit's `sdk/ts/makefun-bot.ts`, vendored byte for byte (excluded from authorship counts).
- `LICENSE` — MIT.
