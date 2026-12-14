import { expect, test } from "bun:test";
import { Hono } from "hono";
import { mintRunAssertion } from "../src/agents/callback-token";
import { createAgentHermesRunRoutes } from "../src/agents/hermes-run-routes";

const TOKEN = "managed-agent-token-0123456789";
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

function leases(calls: string[]) {
  return {
    async acquire(input: { botId: string; runId: string }) {
      calls.push(`acquire:${input.botId}`);
      return { ok: true as const, expiresAt: "2099-01-01T00:00:00.000Z" };
    },
    async release(input: { botId: string; runId: string }) {
      calls.push(`release:${input.botId}`);
      return true;
    },
  };
}

function app(calls: string[], ensure: (botId: string) => Promise<void>) {
  const routes = createAgentHermesRunRoutes({} as never, {
    token: TOKEN,
    encryptionKey: KEY,
    leases: leases(calls) as never,
    profiles: { ensure },
  });
  return new Hono().route("/api/hermes-runs", routes);
}

function acquire(application: Hono): Promise<Response> {
  const run = mintRunAssertion(
    {
      actorId: "person-1",
      botId: "agent-7",
      threadId: "thread-1",
      runId: "run-1",
      depth: 0,
    },
    KEY,
  );
  return Promise.resolve(
    application.request("/api/hermes-runs/leases/acquire", {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ run }),
    }),
  );
}

test("the profile is written while the lease is held, before the run answers", async () => {
  const calls: string[] = [];
  const response = await acquire(
    app(calls, async (botId) => {
      calls.push(`ensure:${botId}`);
    }),
  );
  expect(response.status).toBe(200);
  expect(calls).toEqual(["acquire:agent-7", "ensure:agent-7"]);
});

test("a profile that cannot be written releases the lease and refuses the run", async () => {
  const calls: string[] = [];
  const response = await acquire(
    app(calls, async () => {
      throw new Error("disk full");
    }),
  );
  expect(response.status).toBe(503);
  expect((await response.json()).code).toBe("profile_unavailable");
  expect(calls).toEqual(["acquire:agent-7", "release:agent-7"]);
});
