import { HermesBridge } from "./bridge";
import { loadConfig } from "./config";
import { createHermesFileDelivery } from "./file-delivery";
import { HermesClient } from "./hermes-client";
import { createMcpProxy } from "./mcp-proxy";
import { profileApiKey } from "./profile-key";
import { reconcileAgentHermesRuns } from "./reconcile";
import { createHermesRunRegistry } from "./run-registry";

/**
 * The bridge process. It listens on loopback and nowhere else, because OpenBot is the only caller
 * and the Hermes key lives in this process.
 */
let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
} catch (error) {
  console.error(
    JSON.stringify({
      type: "hermes-bridge-config-error",
      message: error instanceof Error ? error.message : "invalid configuration",
    }),
  );
  process.exit(1);
}

let bridge: HermesBridge;
/*
 * The MCP proxy reads the live run from the bridge, so it is built first with a closure and the
 * bridge is assigned before the server accepts a request.
 */
const mcp =
  config.platformMcpUrl && config.mcpClientToken && config.platformMcpToken
    ? createMcpProxy(
        {
          platformUrl: config.platformMcpUrl,
          platformToken: config.platformMcpToken,
          clientToken: config.mcpClientToken,
          renderUi: (args) => bridge.renderUi(args),
        },
        () => bridge.mcpContext(),
      )
    : undefined;
const runs =
  config.platformRunsUrl && config.platformRunsToken
    ? createHermesRunRegistry(config.platformRunsUrl, config.platformRunsToken)
    : undefined;
/*
 * Where a run hands over a file it produced (`F1`). Its own URL rather than the journal's, because a
 * deployment may journal runs without accepting uploads; absent leaves `MEDIA:` markers stripped and
 * nothing delivered, which is the pre-F1 behaviour.
 */
const files =
  config.platformFilesUrl && config.platformRunsToken
    ? createHermesFileDelivery({
        url: config.platformFilesUrl,
        token: config.platformRunsToken,
      })
    : undefined;
const hermes = new HermesClient(config.hermesBaseUrl, config.hermesApiKey);
// The multiplexed gateway serves each profile at `/p/<profile>` and accepts only that profile's own
// API_SERVER_KEY, which the server wrote into the profile's .env. The key is read per run, so a rotated
// key takes effect without a restart. The global key is only the fallback for a profile with no key.
const hermesFor = (profile: string): HermesClient => {
  const profileKey = config.hermesProfilesHome
    ? profileApiKey(config.hermesProfilesHome, profile)
    : undefined;
  return new HermesClient(
    `${config.hermesBaseUrl}/p/${profile}`,
    profileKey ?? config.hermesApiKey,
  );
};
bridge = new HermesBridge(config, {
  hermes,
  hermesFor,
  ...(mcp ? { mcp } : {}),
  ...(runs ? { runs } : {}),
  ...(files ? { files } : {}),
});
if (runs && config.botId)
  void reconcileAgentHermesRuns({
    registry: runs,
    hermes,
    botId: config.botId,
    log: (line) => console.info(JSON.stringify(line)),
  }).catch((error: unknown) =>
    console.error(
      JSON.stringify({
        type: "hermes-bridge-reconcile-error",
        message: error instanceof Error ? error.message : String(error),
      }),
    ),
  );
const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  // A run can wait for a model for a while; Bun's default idle timeout would cut the SSE stream.
  idleTimeout: 120,
  fetch: (request) =>
    bridge.handle(request).catch((error: unknown) => {
      console.error(
        JSON.stringify({
          type: "hermes-bridge-request-error",
          name: error instanceof Error ? error.name : "unknown",
        }),
      );
      return Response.json(
        { error: "The bridge could not answer." },
        { status: 500 },
      );
    }),
});

const sweep = setInterval(() => {
  void bridge.sweep();
}, 30_000);
sweep.unref();

console.info(
  JSON.stringify({
    type: "hermes-bridge-listening",
    host: config.host,
    port: config.port,
  }),
);

const shutdown = () => {
  clearInterval(sweep);
  server.stop();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
