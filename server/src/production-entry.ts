/*
 * Bun resolves eventsource@3 through its `bun` export before its `require` export. The MCP SDK's
 * CommonJS SSE transport still requires eventsource, so the production process evaluates the ESM
 * module once before the runtime can reach that CJS require.
 */
import "eventsource";
import {
  bridgeEntryFrom,
  bridgeEnvFrom,
  superviseHermesBridge,
} from "./agents/hermes-bridge-process";

/*
 * The Hermes bridge runs beside the server, on loopback, when a Hermes gateway is configured. Its
 * environment is built from what the server already holds, not handed over whole. A misconfigured
 * gateway stops the start here, before anything listens, rather than leaving a half-working server.
 */
const bridgeEnv = bridgeEnvFrom(process.env, Number(process.env.PORT ?? 3001));
if (bridgeEnv)
  superviseHermesBridge({
    entry: bridgeEntryFrom(import.meta.dir),
    env: { PATH: process.env.PATH ?? "", ...bridgeEnv },
    log: (line) => console.info(JSON.stringify(line)),
  });

await import("./index");
