import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AuditEventInput } from "../src/audit";
import { createGithubTokenRoutes } from "../src/computer/github-token-routes";
import { createRunTokens } from "../src/computer/run-tokens";
import { GithubUseError } from "../src/identity/github-token-use";

function harness(options?: {
  tokenFor?: (userId: string) => Promise<{ accessToken: string } | null>;
  audit?: AuditEventInput[];
  now?: () => number;
  sharedComputer?: boolean;
  companyHasOnePerson?: () => Promise<boolean>;
}) {
  const runTokens = createRunTokens({
    secret: "test-run-token-secret",
    now: options?.now ?? (() => 10_000),
  });
  const calls: string[] = [];
  const audit = options?.audit ?? [];
  const app = new Hono().route(
    "/internal/computer",
    createGithubTokenRoutes({
      runTokens,
      tokenFor:
        options?.tokenFor ??
        (async (userId) => {
          calls.push(userId);
          return { accessToken: `token-for-${userId}` };
        }),
      audit: {
        insert: async (event) => {
          audit.push(event);
        },
      },
      sharedComputer: options?.sharedComputer ?? false,
      ...(options?.companyHasOnePerson
        ? { companyHasOnePerson: options.companyHasOnePerson }
        : {}),
    }),
  );
  const ask = (runToken: string) =>
    app.request("http://server.test/internal/computer/github-token", {
      method: "POST",
      headers: { "x-turno-run-token": runToken },
    });
  return { app, runTokens, calls, audit, ask };
}

describe("the run token", () => {
  test("names one run, person and Bot, and is refused after the run ends", () => {
    const { runTokens } = harness();
    const token = runTokens.issue({
      runId: "run-a",
      userId: "user-a",
      agentId: "agent-a",
    });
    expect(runTokens.verify(token)).toMatchObject({
      runId: "run-a",
      userId: "user-a",
      agentId: "agent-a",
    });
    runTokens.end("run-a");
    expect(runTokens.verify(token)).toBeNull();
  });

  test("expires and refuses a tampered token", () => {
    let now = 10_000;
    const runTokens = createRunTokens({
      secret: "test-run-token-secret",
      ttlMs: 1_000,
      now: () => now,
    });
    const token = runTokens.issue({
      runId: "run-a",
      userId: "user-a",
      agentId: "agent-a",
    });
    expect(runTokens.verify(token)).not.toBeNull();
    now += 1_001;
    expect(runTokens.verify(token)).toBeNull();

    const fresh = runTokens.issue({
      runId: "run-b",
      userId: "user-b",
      agentId: "agent-b",
    });
    const [payload, signature] = fresh.split(".");
    expect(runTokens.verify(`${payload}x.${signature}`)).toBeNull();
    expect(runTokens.verify(`${payload}.${signature}x`)).toBeNull();
  });
});

describe("the computer GitHub token endpoint", () => {
  test("person A gets A's token and person B gets B's token on an isolated computer", async () => {
    const { runTokens, calls, audit, ask } = harness();
    const a = runTokens.issue({
      runId: "run-a",
      userId: "user-a",
      agentId: "agent-a",
    });
    const b = runTokens.issue({
      runId: "run-b",
      userId: "user-b",
      agentId: "agent-b",
    });

    const responseA = await ask(a);
    expect(responseA.status).toBe(200);
    expect(await responseA.text()).toBe("token-for-user-a");
    const responseB = await ask(b);
    expect(responseB.status).toBe(200);
    expect(await responseB.text()).toBe("token-for-user-b");
    expect(calls).toEqual(["user-a", "user-b"]);

    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({
      eventType: "github.token.issued",
      actorUserId: "user-a",
      targetId: "agent-a",
      payload: { runId: "run-a" },
    });
    const trail = JSON.stringify(audit);
    expect(trail).not.toContain("token-for-user-a");
    expect(trail).not.toContain("token-for-user-b");
  });

  test("a shared computer with more than one person is refused with 409 and a sentence", async () => {
    const { runTokens, calls, ask } = harness({
      sharedComputer: true,
      companyHasOnePerson: async () => false,
    });
    const token = runTokens.issue({
      runId: "run-a",
      userId: "user-a",
      agentId: "agent-a",
    });

    const response = await ask(token);

    expect(response.status).toBe(409);
    const body = await response.text();
    expect(body).toContain("computador compartilhado");
    expect(body).toContain("mais de uma pessoa");
    expect(body).not.toContain("token-for-user-a");
    // The refusal happens before the person's credential is read at all.
    expect(calls).toEqual([]);
  });

  test("a shared computer with one person still gets the token", async () => {
    const { runTokens, ask } = harness({
      sharedComputer: true,
      companyHasOnePerson: async () => true,
    });
    const token = runTokens.issue({
      runId: "run-a",
      userId: "user-a",
      agentId: "agent-a",
    });

    const response = await ask(token);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("token-for-user-a");
  });

  test("an isolated computer keeps working even with more than one person", async () => {
    const { runTokens, ask } = harness({
      sharedComputer: false,
      companyHasOnePerson: async () => false,
    });
    const token = runTokens.issue({
      runId: "run-a",
      userId: "user-a",
      agentId: "agent-a",
    });

    const response = await ask(token);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("token-for-user-a");
  });

  test("a company read that fails is refused rather than guessed as one person", async () => {
    const { runTokens, calls, ask } = harness({
      sharedComputer: true,
      companyHasOnePerson: async () => {
        throw new Error("the people table is unavailable");
      },
    });
    const token = runTokens.issue({
      runId: "run-a",
      userId: "user-a",
      agentId: "agent-a",
    });

    const response = await ask(token);

    expect(response.status).toBe(409);
    expect(calls).toEqual([]);
  });

  test("a run that has ended is refused even on the same computer", async () => {
    const { runTokens, ask } = harness();
    const ended = runTokens.issue({
      runId: "run-ended",
      userId: "user-a",
      agentId: "agent-a",
    });
    const other = runTokens.issue({
      runId: "run-other",
      userId: "user-b",
      agentId: "agent-b",
    });
    runTokens.end("run-ended");

    const response = await ask(ended);
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("This run is no longer active.");
    expect((await ask(other)).status).toBe(200);
  });

  test("a person with no TurnoGit link gets a 404 and a sentence", async () => {
    const { runTokens, ask } = harness({
      tokenFor: async () => {
        throw new GithubUseError("This person has not connected GitHub.");
      },
    });
    const token = runTokens.issue({
      runId: "run-a",
      userId: "user-a",
      agentId: "agent-a",
    });
    const response = await ask(token);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("This person has not connected GitHub.");
  });

  test("a request with no run token never reaches the person's token", async () => {
    const { app, calls } = harness();
    const response = await app.request(
      "http://server.test/internal/computer/github-token",
      { method: "POST" },
    );
    expect(response.status).toBe(401);
    expect(calls).toEqual([]);
    expect(await response.text()).not.toContain("token-for-user-a");
  });

  test("the token is never in an error body", async () => {
    const { runTokens, ask } = harness({
      tokenFor: async () => {
        throw new Error("upstream said token-for-user-a");
      },
    });
    const token = runTokens.issue({
      runId: "run-a",
      userId: "user-a",
      agentId: "agent-a",
    });
    const response = await ask(token);
    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).toBe("The GitHub token could not be read.");
    expect(body).not.toContain("token-for-user-a");
  });
});
