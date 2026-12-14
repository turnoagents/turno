import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type { BotAccessCheck } from "../src/agents/profile-policy";
import type { AppVariables } from "../src/auth/guards";
import { createPluginRoutes } from "../src/plugins/routes";
import type { PluginStore } from "../src/plugins/store";

/*
 * `POST /api/plugins/skills/:slug/undo` (`SKILL-AUTO`).
 *
 * The chat line's "Desfazer" names a revision and nothing else; this holds what the route does with
 * that name: refuse a body that does not name one, map the store's reason to a status, and pass the
 * person through as themselves. The store is a stub, so this runs without a database.
 */

function appWith(
  outcome: Awaited<ReturnType<PluginStore["undoSkillRevision"]>>,
  calls: { undone: unknown[] } = { undone: [] },
) {
  const store = {
    brokerProvider: "composio" as const,
    readSkillRevision: async (input: {
      actorId: string;
      slug: string;
      version: string;
    }) =>
      input.version === VERSION && input.actorId === "user-1"
        ? {
            slug: input.slug,
            version: input.version,
            previousVersion: "b".repeat(64),
            previous: { instructions: "old" },
            current: { instructions: "new" },
          }
        : null,
    undoSkillRevision: async (input: {
      slug: string;
      version: string;
      actorId: string;
      by: string;
    }) => {
      calls.undone.push(input);
      return outcome;
    },
  } as unknown as PluginStore;
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: "user-1",
      email: "user@openbot.test",
      role: "user",
    });
    await next();
  };
  const canUseBot: BotAccessCheck = async () => true;
  return createPluginRoutes(store, requireUser, canUseBot);
}

const VERSION = "a".repeat(64);

const undo = (app: ReturnType<typeof appWith>, body: unknown) =>
  app.request("http://openbot.test/skills/review-notes/undo", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("undoing a revision over HTTP", () => {
  test("answers with the version it went back to", async () => {
    const calls = { undone: [] as unknown[] };
    const app = appWith(
      {
        ok: true,
        slug: "review-notes",
        version: VERSION,
        previousVersion: "b".repeat(64),
      },
      calls,
    );
    const response = await undo(app, { version: VERSION });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      slug: "review-notes",
      previousVersion: "b".repeat(64),
    });
    // The person came from the session, never from the body.
    expect(calls.undone).toEqual([
      {
        slug: "review-notes",
        version: VERSION,
        actorId: "user-1",
        by: "user@openbot.test",
      },
    ]);
  });

  test.each([
    ["missing", {}],
    ["not a string", { version: 42 }],
    ["not a version", { version: "abc" }],
  ])("refuses a body with %s", async (_name, body) => {
    const calls = { undone: [] as unknown[] };
    const app = appWith(
      { ok: false, reason: "not-found", refusal: "unreachable" },
      calls,
    );
    const response = await undo(app, body);
    expect(response.status).toBe(400);
    // Nothing reached the store, so a malformed body cannot undo anything.
    expect(calls.undone).toEqual([]);
  });

  test.each([
    ["not-found", 404],
    ["not-yours", 403],
    ["created-here", 409],
    ["changed-since", 409],
  ] as const)("answers %s with %i", async (reason, status) => {
    const app = appWith({ ok: false, reason, refusal: "A sentence." });
    const response = await undo(app, { version: VERSION });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: "A sentence." });
  });
});

test("reads revision through the authenticated user and hides absent ones", async () => {
  const app = appWith({ ok: false, reason: "not-found", refusal: "unused" });
  const response = await app.request(
    `http://openbot.test/skills/review-notes/revisions/${VERSION}`,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toMatchObject({
    previous: { instructions: "old" },
    current: { instructions: "new" },
  });
  const missing = await app.request(
    "http://openbot.test/skills/review-notes/revisions/missing",
  );
  expect(missing.status).toBe(404);
});
