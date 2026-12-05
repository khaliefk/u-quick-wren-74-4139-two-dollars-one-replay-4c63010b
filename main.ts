// Paper bot for "Two Dollars, One Replay": trades the pump.fun bonding-curve
// replay (agent-fun/replay/v2) over stdin/stdout. The strategy (launch lane,
// momentum lane, guardrail probes) lives in strategy.ts; the wire protocol
// is the kit's SDK shim, vendored in vendor/makefun-bot.ts.
//
// The grader runs `node /bot/main.ts`. Standard library only, deterministic:
// the same hello and batch stream always produces the same orders.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
