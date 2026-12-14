import { expect, test } from "bun:test";
import { HermesBridge } from "../src/bridge";
import type { BridgeConfig } from "../src/config";
import { profileNameFor } from "../src/profile-name";
import { FakeHermes } from "./fake-hermes";

const TOKEN = "openbot-agent-token-0123456789";

function config(): BridgeConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    agentToken: TOKEN,
    hermesBaseUrl: "http://hermes.test:8642",
    hermesApiKey: "hermes-api-key-0123456789",
    maxInputChars: 1_000,
    maxOutputChars: 10_000,
    maxConcurrent: 2,
    runTimeoutMs: 2_000,
    pendingTtlMs: 60_000,
    maxBodyBytes: 100_000,
  };
}

function run(botId?: string): Request {
  return new Request("http://bridge.test/ag-ui", {
    method: "POST",
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      threadId: "thread-1",
      runId: "run-1",
      messages: [{ id: "m-1", role: "user", content: "Olá" }],
      tools: [],
      context: [],
      state: {},
      forwardedProps: botId ? { openbotBotId: botId } : {},
    }),
  });
}

test("a run goes to the Hermes profile of its Bot, named by the server-set bot id", async () => {
  const fallback = new FakeHermes();
  const perProfile = new Map<string, FakeHermes>();
  const bridge = new HermesBridge(config(), {
    hermes: fallback,
    hermesFor: (profile) => {
      let client = perProfile.get(profile);
      if (!client) {
        client = new FakeHermes();
        perProfile.set(profile, client);
      }
      return client;
    },
  });
  const response = await bridge.handle(run("agent-7"));
  expect(response.status).toBe(200);
  await response.text();
  const profile = profileNameFor("agent-7");
  expect(perProfile.get(profile)?.creates).toHaveLength(1);
  expect(fallback.creates).toHaveLength(0);
});

test("a run without a bot id uses the default client, as before", async () => {
  const fallback = new FakeHermes();
  const bridge = new HermesBridge(config(), {
    hermes: fallback,
    hermesFor: () => {
      throw new Error("no profile should be chosen");
    },
  });
  const response = await bridge.handle(run());
  expect(response.status).toBe(200);
  await response.text();
  expect(fallback.creates).toHaveLength(1);
});
