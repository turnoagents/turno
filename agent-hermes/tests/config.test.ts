import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";

const TOKEN = "openbot-agent-token-0123456789";

function keyFile(contents = "hermes-key-0123456789\n"): string {
  const directory = mkdtempSync(join(tmpdir(), "hermes-bridge-"));
  const path = join(directory, "api_server_key");
  writeFileSync(path, contents, { mode: 0o600 });
  return path;
}

test("the defaults listen on loopback and read the key from a file", () => {
  const config = loadConfig({
    OPENBOT_AGENT_TOKEN: TOKEN,
    HERMES_API_KEY_FILE: keyFile(),
  });
  expect(config.host).toBe("127.0.0.1");
  expect(config.port).toBe(47821);
  expect(config.hermesBaseUrl).toBe("http://127.0.0.1:8652");
  expect(config.hermesApiKey).toBe("hermes-key-0123456789");
  expect(config.maxInputChars).toBe(8_000);
});

test("a non-loopback host is refused by default", () => {
  expect(() =>
    loadConfig({
      HOST: "0.0.0.0",
      OPENBOT_AGENT_TOKEN: TOKEN,
      HERMES_API_KEY: "hermes-key-0123456789",
    }),
  ).toThrow(/loopback/);
});

test("a non-loopback host is allowed only with the network opt-in and keeps the token", () => {
  const config = loadConfig({
    HOST: "0.0.0.0",
    HERMES_BRIDGE_ALLOW_NETWORK: "1",
    OPENBOT_AGENT_TOKEN: TOKEN,
    HERMES_API_KEY: "hermes-key-0123456789",
  });
  expect(config.host).toBe("0.0.0.0");
  expect(() =>
    loadConfig({
      HOST: "0.0.0.0",
      HERMES_BRIDGE_ALLOW_NETWORK: "1",
      HERMES_API_KEY: "hermes-key-0123456789",
    }),
  ).toThrow(/OPENBOT_AGENT_TOKEN/);
});

test("the OpenBot token is required", () => {
  expect(() => loadConfig({ HERMES_API_KEY: "hermes-key-0123456789" })).toThrow(
    /OPENBOT_AGENT_TOKEN/,
  );
});

test("a profile .env supplies its own API_SERVER_KEY", () => {
  const config = loadConfig({
    OPENBOT_AGENT_TOKEN: TOKEN,
    HERMES_API_KEY_FILE: keyFile(
      "OPENBOT_MODEL_API_KEY=sk-model\nAPI_SERVER_KEY=profile-key-0123456789\n",
    ),
  });
  expect(config.hermesApiKey).toBe("profile-key-0123456789");
});

test("the Hermes key needs exactly one source", () => {
  expect(() => loadConfig({ OPENBOT_AGENT_TOKEN: TOKEN })).toThrow(
    /HERMES_API_KEY/,
  );
  expect(() =>
    loadConfig({
      OPENBOT_AGENT_TOKEN: TOKEN,
      HERMES_API_KEY: "hermes-key-0123456789",
      HERMES_API_KEY_FILE: keyFile(),
    }),
  ).toThrow(/not both/);
});

test("the MCP proxy is off by default and one run is the default concurrency", () => {
  const config = loadConfig({
    OPENBOT_AGENT_TOKEN: TOKEN,
    HERMES_API_KEY: "hermes-key-0123456789",
  });
  expect(config.maxConcurrent).toBe(1);
  expect(config.mcpPath).toBe("/mcp");
  expect(config.mcpClientToken).toBe(TOKEN);
  expect(config.platformMcpUrl).toBeUndefined();
});

test("a Platform MCP URL enables the proxy and validates its shape", () => {
  const config = loadConfig({
    OPENBOT_AGENT_TOKEN: TOKEN,
    HERMES_API_KEY: "hermes-key-0123456789",
    PLATFORM_MCP_URL: "http://127.0.0.1:3906/api/mcp",
    PLATFORM_MCP_TOKEN: "platform-token-0123456789",
    MCP_CLIENT_TOKEN: "hermes-token-0123456789",
  });
  expect(config.platformMcpUrl).toBe("http://127.0.0.1:3906/api/mcp");
  expect(config.platformMcpToken).toBe("platform-token-0123456789");
  expect(config.mcpClientToken).toBe("hermes-token-0123456789");
  expect(() =>
    loadConfig({
      OPENBOT_AGENT_TOKEN: TOKEN,
      HERMES_API_KEY: "hermes-key-0123456789",
      PLATFORM_MCP_URL: "ftp://example.test/mcp",
    }),
  ).toThrow(/PLATFORM_MCP_URL/);
  expect(() =>
    loadConfig({
      OPENBOT_AGENT_TOKEN: TOKEN,
      HERMES_API_KEY: "hermes-key-0123456789",
      PLATFORM_MCP_URL: "http://user:secret@example.test/mcp",
    }),
  ).toThrow(/credentials/);
  expect(() =>
    loadConfig({
      OPENBOT_AGENT_TOKEN: TOKEN,
      HERMES_API_KEY: "hermes-key-0123456789",
      MCP_PATH: "mcp",
    }),
  ).toThrow(/MCP_PATH/);
});

test("the run journal needs a URL and inherits the platform token", () => {
  const config = loadConfig({
    OPENBOT_AGENT_TOKEN: TOKEN,
    HERMES_API_KEY: "hermes-key-0123456789",
    PLATFORM_MCP_URL: "http://127.0.0.1:3906/api/mcp",
    PLATFORM_RUNS_URL: "http://127.0.0.1:3906/api/hermes-runs",
    HERMES_BOT_ID: "revenda-followup",
  });
  expect(config.platformRunsUrl).toBe("http://127.0.0.1:3906/api/hermes-runs");
  expect(config.platformRunsToken).toBe(TOKEN);
  expect(config.botId).toBe("revenda-followup");
  expect(() =>
    loadConfig({
      OPENBOT_AGENT_TOKEN: TOKEN,
      HERMES_API_KEY: "hermes-key-0123456789",
      PLATFORM_RUNS_URL: "ftp://example.test/runs",
    }),
  ).toThrow(/PLATFORM_RUNS_URL/);
});

test("a malformed limit is refused instead of silently clamped", () => {
  expect(() =>
    loadConfig({
      OPENBOT_AGENT_TOKEN: TOKEN,
      HERMES_API_KEY: "hermes-key-0123456789",
      MAX_CONCURRENT: "0",
    }),
  ).toThrow(/MAX_CONCURRENT/);
});

test("an unreadable key file is refused without printing its path", () => {
  expect(() =>
    loadConfig({
      OPENBOT_AGENT_TOKEN: TOKEN,
      HERMES_API_KEY_FILE: join(tmpdir(), "does-not-exist-hermes-key"),
    }),
  ).toThrow(/could not be read/);
});
