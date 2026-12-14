import { expect, test } from "bun:test";
import { Hono } from "hono";
import { createGithubTokenRoutes } from "../src/computer/github-token-routes";
import { createRunTokens } from "../src/computer/run-tokens";

/**
 * P2 — the route fails open when the caller omits `sharedComputer`.
 *
 * `githubToken.sharedComputer` is optional, and "absent means isolated, which is the
 * deployment's own claim" (`server/src/app.ts`). The production caller passes it, but a
 * second caller (a worker, a test harness, a future entry point) that forgets it turns
 * the #234 lock off silently: a shared computer with two people still gets the token.
 *
 * The safe default for a security control is to refuse when the deployment has not said
 * which computer it is. The fix is to make the flag required, or to have the route ask
 * the provider itself instead of trusting an optional boolean.
 *
 * Expected failure: with the flag omitted and `companyHasOnePerson` answering false, the
 * route answers 200 today.
 */
test("P2: a route mounted without the shared flag refuses instead of assuming isolation", async () => {
  const runTokens = createRunTokens({ secret: "adv234-shared-default" });
  const app = new Hono().route(
    "/internal/computer",
    createGithubTokenRoutes({
      runTokens,
      tokenFor: async () => ({ accessToken: "token-for-user-a" }),
      // The type requires the flag; at runtime this is the caller that forgot it. Anything
      // other than `false` must be treated as a shared computer.
      sharedComputer: undefined as unknown as boolean,
      companyHasOnePerson: async () => false,
    }),
  );

  const token = runTokens.issue({
    runId: "run-a",
    userId: "user-a",
    agentId: "agent-a",
  });
  const response = await app.request(
    "http://server.test/internal/computer/github-token",
    {
      method: "POST",
      headers: { "x-turno-run-token": token },
    },
  );

  expect(response.status).toBe(409);
  expect(await response.text()).toContain("computador compartilhado");
});
