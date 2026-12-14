/**
 * The Hermes bridge, run as a child of the server.
 *
 * The bridge listens on loopback only, so it is not reachable from the network, and it runs in the
 * server's own container: the server starts it when a Hermes gateway is configured
 * (`HERMES_BASE_URL`), watches it, and restarts it with a growing delay when it exits. The bridge is
 * given only what it needs, not the server's environment, so its secrets stay out of its reach.
 */
import { join } from "node:path";

export type BridgeLog = (line: Record<string, unknown>) => void;

const BRIDGE_PORT_DEFAULT = 47821;
const RESTART_BASE_MS = 1_000;
const RESTART_MAX_MS = 30_000;
/** A run that lasted this long was healthy, so its next failure starts the delay over. */
const HEALTHY_MS = 60_000;

/**
 * The environment the bridge is started with, or undefined when no Hermes gateway is configured.
 * Throws when the gateway is configured but the bridge cannot be given a token or a key.
 */
export function bridgeEnvFrom(
  environment: Record<string, string | undefined>,
  serverPort: number,
): Record<string, string> | undefined {
  const gateway = environment.HERMES_BASE_URL?.trim();
  if (!gateway) return undefined;
  const token = environment.MANAGED_AGENT_TOKEN?.trim();
  if (!token)
    throw new Error(
      "MANAGED_AGENT_TOKEN must be set when HERMES_BASE_URL is set.",
    );
  const key = environment.HERMES_API_KEY?.trim();
  if (!key)
    throw new Error("HERMES_API_KEY must be set when HERMES_BASE_URL is set.");
  const port =
    environment.HERMES_BRIDGE_PORT?.trim() || String(BRIDGE_PORT_DEFAULT);
  /*
   * Loopback by default; the stack's private network when the gateway is its own container.
   *
   * A profile's MCP server is the bridge, and the gateway connects to it from another container, so
   * `127.0.0.1` there is the gateway's own loopback and every tool call failed. `HERMES_BRIDGE_HOST`
   * is how a deployment names the address the gateway reaches the server by (`server` in the compose
   * file). Setting it means the bridge must listen beyond loopback, which is the opt-in the bridge
   * already has: `HERMES_BRIDGE_ALLOW_NETWORK=1`, no published port, and the token below on every
   * request. Without it the bridge stays on loopback, as a host install needs.
   */
  const networkHost = environment.HERMES_BRIDGE_HOST?.trim();
  return {
    HOST: networkHost ? "0.0.0.0" : "127.0.0.1",
    ...(networkHost ? { HERMES_BRIDGE_ALLOW_NETWORK: "1" } : {}),
    PORT: port,
    HERMES_BASE_URL: gateway,
    HERMES_API_KEY: key,
    // The server calls the bridge with this token (MANAGED_AGENT_TOKEN), and the bridge calls back
    // to the server's run journal with the same one. With the bridge on the network it is the only
    // thing between another container and this Bot's tools, so it is not optional there.
    OPENBOT_AGENT_TOKEN: token,
    PLATFORM_RUNS_URL: `http://127.0.0.1:${serverPort}/api/hermes-runs`,
    PLATFORM_RUNS_TOKEN: token,
    /*
     * The Platform MCP the bridge proxies for Hermes: the server's own route, which is where the
     * approvals and the Bot's tools live. Without it the bridge starts no MCP proxy at all, so every
     * profile's `mcp_servers.plataforma` pointed at a path the bridge answered 404 for — measured on
     * the L1c proof, where the gateway logged "MCP server 'plataforma' ... Not Found" and the Bot
     * ran with no tools.
     */
    PLATFORM_MCP_URL: `http://127.0.0.1:${serverPort}/api/mcp`,
    MCP_PATH: "/mcp",
    // The bridge reads each profile's own gateway key from here (agent-hermes/src/profile-key.ts).
    ...(environment.HERMES_PROFILES_HOME?.trim()
      ? { HERMES_PROFILES_HOME: environment.HERMES_PROFILES_HOME.trim() }
      : {}),
  };
}

export type HermesBridgeProcess = {
  /** Stops the bridge and its restarts. Resolves once the child has exited. */
  stop(): Promise<void>;
};

export type SuperviseOptions = {
  /** The bridge's entry file (agent-hermes/src/index.ts). */
  entry: string;
  env: Record<string, string>;
  log: BridgeLog;
  restartBaseMs?: number;
  restartMaxMs?: number;
  /** Test seam: the process starter. Defaults to starting this Bun on the entry file. */
  start?: (
    entry: string,
    env: Record<string, string>,
  ) => {
    exited: Promise<number>;
    kill(): void;
  };
};

function defaultStart(entry: string, env: Record<string, string>) {
  const child = Bun.spawn([process.execPath, entry], {
    env,
    stdout: "inherit",
    stderr: "inherit",
  });
  return { exited: child.exited, kill: () => child.kill() };
}

/** Starts the bridge and keeps it running until `stop()`. */
export function superviseHermesBridge(
  options: SuperviseOptions,
): HermesBridgeProcess {
  const start = options.start ?? defaultStart;
  const base = options.restartBaseMs ?? RESTART_BASE_MS;
  const max = options.restartMaxMs ?? RESTART_MAX_MS;
  let stopping = false;
  let delay = base;
  let current: { kill(): void } | undefined;
  const sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));

  const loop = (async () => {
    while (!stopping) {
      const startedAt = Date.now();
      const child = start(options.entry, options.env);
      current = child;
      const code = await child.exited;
      current = undefined;
      if (stopping) return;
      if (Date.now() - startedAt >= HEALTHY_MS) delay = base;
      options.log({ type: "hermes-bridge.exited", code, restartInMs: delay });
      await sleep(delay);
      delay = Math.min(delay * 2, max);
    }
  })();

  return {
    async stop() {
      stopping = true;
      current?.kill();
      await loop;
    },
  };
}

/** Where the bridge's entry is, from the server's own source: `../../agent-hermes/src/index.ts`. */
export function bridgeEntryFrom(serverSourceDir: string): string {
  return join(serverSourceDir, "..", "..", "agent-hermes", "src", "index.ts");
}
