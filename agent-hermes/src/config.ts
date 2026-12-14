import { readFileSync } from "node:fs";

/**
 * What the bridge reads from its environment, and nothing else.
 *
 * THE HERMES KEY IS READ HERE AND NOWHERE ELSE. It is either `HERMES_API_KEY` or the contents of
 * the file `HERMES_API_KEY_FILE` names, which is how a deployment keeps it out of `docker inspect`
 * and out of a process listing. It is never logged, never put in an event and never sent to the
 * OpenBot side: only the bridge's own HTTP client uses it.
 */
export type BridgeConfig = {
  /** Loopback only. A host that is not loopback is refused at boot. */
  host: string;
  port: number;
  /** The shared secret OpenBot presents, as `Authorization: Bearer` or its managed-agent header. */
  agentToken: string;
  hermesBaseUrl: string;
  hermesApiKey: string;
  /** The Hermes home the server writes profiles into; its profiles carry their own gateway keys. */
  hermesProfilesHome?: string;
  maxInputChars: number;
  maxOutputChars: number;
  maxConcurrent: number;
  runTimeoutMs: number;
  pendingTtlMs: number;
  maxBodyBytes: number;
  /** Where Hermes reaches the bridge's MCP proxy. Absent disables the proxy. */
  mcpPath?: string;
  /** The Bearer Hermes presents to the bridge's MCP proxy. Defaults to the bridge token. */
  mcpClientToken?: string;
  /** The Platform MCP endpoint the bridge forwards to. Absent leaves `/mcp` closed. */
  platformMcpUrl?: string;
  /** The Bearer the bridge presents to the Platform. Defaults to the bridge token. */
  platformMcpToken?: string;
  /** The Platform run-journal endpoint. Absent leaves run recording and reconciliation off. */
  platformRunsUrl?: string;
  /** Where a file this run produced is handed over (`F1`). Absent leaves `MEDIA:` markers inert. */
  platformFilesUrl?: string;
  /** The Bearer for the run journal. Defaults to the Platform MCP token, then the bridge token. */
  platformRunsToken?: string;
  /** This bridge's Bot, used to find its own orphaned runs at boot. */
  botId?: string;
};

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

function text(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

function number(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = text(env, name);
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error(`${name} must be an integer from ${min} to ${max}.`);
  return value;
}

function baseUrl(env: NodeJS.ProcessEnv): string {
  const raw = text(env, "HERMES_BASE_URL") ?? "http://127.0.0.1:8652";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("HERMES_BASE_URL must be an http(s) URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error("HERMES_BASE_URL must be an http(s) URL.");
  if (url.username || url.password)
    throw new Error("HERMES_BASE_URL must not carry credentials.");
  return url.toString().replace(/\/+$/, "");
}

function hermesKey(env: NodeJS.ProcessEnv): string {
  const inline = text(env, "HERMES_API_KEY");
  const file = text(env, "HERMES_API_KEY_FILE");
  if (inline && file)
    throw new Error("Set HERMES_API_KEY or HERMES_API_KEY_FILE, not both.");
  if (inline) return inline;
  if (!file)
    throw new Error(
      "Set HERMES_API_KEY or HERMES_API_KEY_FILE to the Hermes API key.",
    );
  let contents: string;
  try {
    contents = readFileSync(file, "utf8");
  } catch {
    throw new Error("HERMES_API_KEY_FILE could not be read.");
  }
  /*
   * A profile's `.env` is the natural file: it holds the profile's own API_SERVER_KEY beside the
   * model and MCP values. A plain one-line key file still works, which is what the container image
   * writes.
   */
  const fromEnv = /^API_SERVER_KEY=(.+)$/m.exec(contents)?.[1];
  const value = (fromEnv ?? contents).trim();
  if (!value) throw new Error("HERMES_API_KEY_FILE is empty.");
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BridgeConfig {
  const host = text(env, "HOST") ?? "127.0.0.1";
  // Non-loopback listening is opt-in, for the bridge inside a container on a private compose
  // network with no published port. The OpenBot token below is still required on every request.
  const allowNetwork = env.HERMES_BRIDGE_ALLOW_NETWORK === "1";
  if (!LOOPBACK_HOSTS.has(host) && !allowNetwork)
    throw new Error(
      "The bridge listens on loopback only. Set HOST to 127.0.0.1 or ::1, or set HERMES_BRIDGE_ALLOW_NETWORK=1 inside a private network.",
    );
  const agentToken = text(env, "OPENBOT_AGENT_TOKEN");
  if (!agentToken)
    throw new Error(
      "Set OPENBOT_AGENT_TOKEN to the same value as MANAGED_AGENT_TOKEN on the OpenBot server.",
    );
  const platformMcpUrl = text(env, "PLATFORM_MCP_URL");
  if (platformMcpUrl) {
    let parsed: URL;
    try {
      parsed = new URL(platformMcpUrl);
    } catch {
      throw new Error("PLATFORM_MCP_URL must be an http(s) URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      throw new Error("PLATFORM_MCP_URL must be an http(s) URL.");
    if (parsed.username || parsed.password)
      throw new Error("PLATFORM_MCP_URL must not carry credentials.");
  }
  const platformFilesUrl = text(env, "PLATFORM_FILES_URL");
  const platformRunsUrl = text(env, "PLATFORM_RUNS_URL");
  if (platformRunsUrl) {
    let parsed: URL;
    try {
      parsed = new URL(platformRunsUrl);
    } catch {
      throw new Error("PLATFORM_RUNS_URL must be an http(s) URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      throw new Error("PLATFORM_RUNS_URL must be an http(s) URL.");
    if (parsed.username || parsed.password)
      throw new Error("PLATFORM_RUNS_URL must not carry credentials.");
  }
  const mcpPath = text(env, "MCP_PATH") ?? "/mcp";
  if (!mcpPath.startsWith("/") || mcpPath.startsWith("//"))
    throw new Error("MCP_PATH must be an absolute path such as /mcp.");
  const platformMcpToken = text(env, "PLATFORM_MCP_TOKEN") ?? agentToken;
  return {
    host,
    port: number(env, "PORT", 47821, 1, 65_535),
    agentToken,
    hermesBaseUrl: baseUrl(env),
    hermesApiKey: hermesKey(env),
    ...(text(env, "HERMES_PROFILES_HOME")
      ? { hermesProfilesHome: text(env, "HERMES_PROFILES_HOME") as string }
      : {}),
    maxInputChars: number(env, "MAX_INPUT_CHARS", 8_000, 1, 100_000),
    maxOutputChars: number(env, "MAX_OUTPUT_CHARS", 12_000, 1, 200_000),
    // One run per Bot at a time. The MCP proxy has no per-call run header; a second concurrent run
    // would make every tool call ambiguous. The plan's queue is the OpenBot side.
    maxConcurrent: number(env, "MAX_CONCURRENT", 1, 1, 64),
    runTimeoutMs: number(env, "RUN_TIMEOUT_MS", 120_000, 1_000, 600_000),
    pendingTtlMs: number(env, "PENDING_TTL_MS", 600_000, 10_000, 3_600_000),
    maxBodyBytes: number(env, "MAX_BODY_BYTES", 1_000_000, 1_024, 10_000_000),
    mcpPath,
    mcpClientToken: text(env, "MCP_CLIENT_TOKEN") ?? agentToken,
    ...(platformMcpUrl ? { platformMcpUrl } : {}),
    platformMcpToken,
    ...(platformRunsUrl ? { platformRunsUrl } : {}),
    ...(platformFilesUrl ? { platformFilesUrl } : {}),
    platformRunsToken: text(env, "PLATFORM_RUNS_TOKEN") ?? platformMcpToken,
    ...(text(env, "HERMES_BOT_ID")
      ? { botId: text(env, "HERMES_BOT_ID") as string }
      : {}),
  };
}
