import { expect, test } from "bun:test";
import { Hono } from "hono";
import { createGithubTokenRoutes } from "../src/computer/github-token-routes";
import { createRunTokens } from "../src/computer/run-tokens";

/**
 * The attacks the new run-token-only route closes, kept as passing tests.
 *
 * A's token asks for A's GitHub token; B's token asks for B's. A modified payload does not
 * verify. A token after the run ends or after its 20 minutes is refused. The old
 * `COMPUTER_TOKEN` is not a credential here: without a run token the route answers 401 even
 * when that bearer is offered. The audit trail carries the run, not the token.
 */
function harness() {
  const runTokens = createRunTokens({ secret: "adv234b-scope" });
  const calls: string[] = [];
  const audit: unknown[] = [];
  const app = new Hono().route(
    "/internal/computer",
    createGithubTokenRoutes({
      runTokens,
      tokenFor: async (userId) => {
        calls.push(userId);
        return { accessToken: `token-for-${userId}` };
      },
      audit: {
        insert: async (event) => {
          audit.push(event);
        },
      },
      // Isolated: the company gate is not what this file measures.
      sharedComputer: false,
    }),
  );
  const ask = (runToken?: string, computerToken?: string) =>
    app.request("http://server.test/internal/computer/github-token", {
      method: "POST",
      headers: {
        ...(runToken ? { "x-turno-run-token": runToken } : {}),
        ...(computerToken ? { authorization: `Bearer ${computerToken}` } : {}),
      },
    });
  return { runTokens, calls, audit, ask };
}

test("A's run token gets A's GitHub token, never B's", async () => {
  const { runTokens, calls, ask } = harness();
  const a = runTokens.issue({
    runId: "run-a",
    userId: "user-a",
    agentId: "bot-a",
  });
  const b = runTokens.issue({
    runId: "run-b",
    userId: "user-b",
    agentId: "bot-b",
  });

  expect(await (await ask(a)).text()).toBe("token-for-user-a");
  expect(await (await ask(b)).text()).toBe("token-for-user-b");
  expect(calls).toEqual(["user-a", "user-b"]);
});

test("a modified run-token payload does not verify", async () => {
  const { runTokens, ask } = harness();
  const token = runTokens.issue({
    runId: "run-a",
    userId: "user-a",
    agentId: "bot-a",
  });
  const [payload, signature] = token.split(".");
  const decoded = JSON.parse(Buffer.from(payload, "base64url").toString());
  decoded.userId = "user-b";
  const forged = `${Buffer.from(JSON.stringify(decoded)).toString("base64url")}.${signature}`;

  expect((await ask(forged)).status).toBe(401);
});

test("the run token dies at the end of the run and at its 20-minute expiry", async () => {
  let now = 1_000;
  const runTokens = createRunTokens({
    secret: "adv234b-scope",
    now: () => now,
  });
  const ended = runTokens.issue({
    runId: "run-ended",
    userId: "user-a",
    agentId: "bot-a",
  });
  const expiring = runTokens.issue({
    runId: "run-expiring",
    userId: "user-a",
    agentId: "bot-a",
  });
  runTokens.end("run-ended");
  now += 20 * 60_000 + 1;

  const app = new Hono().route(
    "/internal/computer",
    createGithubTokenRoutes({
      runTokens,
      tokenFor: async () => ({ accessToken: "x" }),
      sharedComputer: false,
    }),
  );
  const ask = (token: string) =>
    app.request("http://server.test/internal/computer/github-token", {
      method: "POST",
      headers: { "x-turno-run-token": token },
    });

  expect((await ask(ended)).status).toBe(401);
  expect((await ask(expiring)).status).toBe(401);
});

test("the old computer token is not a credential on this route", async () => {
  const { ask } = harness();
  const response = await ask(undefined, "old-computer-token");
  expect(response.status).toBe(401);
  expect(await response.text()).not.toContain("token-for-");
});

test("the audit trail carries the run, not the token", async () => {
  const { runTokens, audit, ask } = harness();
  const token = runTokens.issue({
    runId: "run-a",
    userId: "user-a",
    agentId: "bot-a",
  });
  await ask(token);
  const trail = JSON.stringify(audit);
  expect(trail).toContain("github.token.issued");
  expect(trail).toContain("run-a");
  expect(trail).not.toContain("token-for-user-a");
  expect(trail).not.toContain(token);
});
