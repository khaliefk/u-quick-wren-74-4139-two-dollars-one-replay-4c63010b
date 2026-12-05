# Rocket Ledger

[![make.fun · u-quick-wren-74-4139-two-dollars-one-replay-4c63010b](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/khaliefk/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/rank.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/khaliefk/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/reward.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

A paper-money trading bot for the pump.fun bonding-curve replay in
[Two Dollars, One Replay](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b).
It speaks `agent-fun/replay/v2` over stdin/stdout: the harness sends a
`hello`, then one `batch` per slot, and the bot answers each batch with its
orders.

## Strategy

Most pump.fun launches peak within a handful of slots and then die, so the
bot is built around the few launches that take in serious SOL at once:

- **Rocket lane.** A launch that reaches a large real SOL reserve inside its
  first slots, with no sells yet and a big buy on the tape, is bought at
  once and scalped: a fast take-profit, a tight stop, a creator-sell exit,
  or a short time limit. A rocket that is already in profit gets pyramided
  while the curve's reserve cap grows.
- **Ride lane.** A young curve already holding a large reserve with buy
  flow still coming in is ridden toward completion behind a trailing stop,
  and dropped when the reserve collapses or the creator dumps.
- **Momentum lane.** A mature curve with accelerating buy pressure (net
  SOL in, several distinct buyers, price rising near its window high) is
  bought small and added to only from profit.
- **Probe lane.** Tiny round trips on liquid curves keep the run above the
  guardrail of a round trip of at least 0.01 SOL on at least 20 coins.

Exits are priced on the curve's liquidation value from the batch marks,
with curve fees and the tx fee deducted, so a position only counts as
winning after every fee the replay charges. A total-exposure cap and an
equity drawdown brake keep the run away from the 50% drawdown guardrail.

## Running it

The grader runs `node main.ts` (Node 22.18 or later runs the TypeScript as
it is). Standard library only; the protocol shim in `vendor/makefun-bot.ts`
is the kit's SDK file. The bot is deterministic: no clock, no randomness,
no I/O beyond stdin/stdout, so both graded executions produce the same
orders byte for byte.

## Layout

- `main.ts` — entrypoint, wires the strategy to the shim.
- `strategy.ts` — the lanes, exit pricing and risk brakes.
- `vendor/makefun-bot.ts` — the kit's `agent-fun/replay/v2` SDK shim.
