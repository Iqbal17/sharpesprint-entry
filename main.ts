// Clean-line sniper for the Pump.fun Sharpe Sprint (agent-fun/replay/v2).
// The grader starts `node /bot/main.ts`: the vendored SDK shim speaks the
// NDJSON protocol on stdin/stdout and hands every batch to the strategy in
// strategy.ts. The entrypoint stays this thin on purpose — all judgement
// lives in the strategy, and nothing here touches the clock, the
// environment, or randomness, because the two graded executions must emit
// byte-identical action logs.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
