import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createHostAccessBroker } from "../src/host-access/broker";
import { createHostAccessRoutes } from "../src/host-access/routes";

/**
 * #426 — the desktop hands back the folders it held while the server was restarting.
 *
 * The desktop revokes a folder on the first poll nobody answers, and the server keeps grants only in
 * memory, so a restart used to end every approved folder: Settings → Computer read "No folders
 * approved" and the Bot was told its folder access had ended. A restart is not a Stop.
 *
 * The desktop now holds them for a grace period and calls this route once the server answers. The
 * server is being TOLD what exists, so everything here is fail-closed: a grant it cannot place, one
 * a person already revoked, or a request without the host token does not return a folder to use.
 */

function appFor(
  desktopToken = "desktop-token",
  people: Record<string, { role: "admin" | "user"; revoked: boolean }> = {
    "user-a": { role: "user", revoked: false },
  },
  bots: Record<string, string> = { "bot-a": "user-a" },
) {
  const broker = createHostAccessBroker();
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/host-access",
    createHostAccessRoutes({
      broker,
      desktopToken,
      requireUser: async (context, next) => {
        context.set("actor", {
          id: "user-a",
          email: "user@example.test",
          role: "user",
        });
        await next();
      },
      // The real check: a Bot exists, belongs to the person (or they are an admin), not deleted.
      canUseBot: async (actor, botId) => {
        const owner = bots[botId];
        return (
          owner !== undefined && (owner === actor.id || actor.role === "admin")
        );
      },
      personOf: async (userId) => people[userId] ?? null,
      botName: async () => "Bot A",
    }),
  );
  return { app, broker };
}

const HELD = {
  grantId: "grant-1",
  botId: "bot-a",
  actorId: "user-a",
  displayName: "Documents",
  root: "/Users/me/Documents",
};

const desktop = { authorization: "Bearer desktop-token" };

const restore = (app: Hono<{ Variables: AppVariables }>, body: unknown) =>
  app.request("/api/host-access/desktop/restore", {
    method: "POST",
    headers: { ...desktop, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("handing the folders back", () => {
  test("a grant the desktop held comes back to the person who approved it", async () => {
    const { app, broker } = appFor();

    const response = await restore(app, { grants: [HELD] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ restored: ["grant-1"] });

    // Live again for its person, and for nobody else.
    const mine = broker.statusFor("user-a").grants;
    expect(mine.map((grant) => grant.id)).toEqual(["grant-1"]);
    expect(mine[0]?.revoked).toBe(false);
    expect(mine[0]?.root).toBe("/Users/me/Documents");
    expect(broker.statusFor("user-b").grants).toEqual([]);
  });

  test("a grant the person revoked meanwhile is NOT brought back", async () => {
    const { app, broker } = appFor();
    // The server still knows it, revoked: a Stop, or a removal made before the restart landed.
    broker.rememberGrant({ ...HELD, id: HELD.grantId, revoked: true });

    const response = await restore(app, { grants: [HELD] });
    expect(response.status).toBe(200);
    // Not in the accepted list, so the desktop ends its copy too.
    expect(await response.json()).toEqual({ restored: [] });
    expect(broker.statusFor("user-a").grants[0]?.revoked).toBe(true);
  });

  test("a known live grant is accepted without being changed", async () => {
    const { app, broker } = appFor();
    broker.rememberGrant({ ...HELD, id: HELD.grantId, revoked: false });

    expect(await (await restore(app, { grants: [HELD] })).json()).toEqual({
      restored: ["grant-1"],
    });
  });

  test("no host token is refused, so another client cannot recreate folders", async () => {
    const { app, broker } = appFor();
    const response = await app.request("/api/host-access/desktop/restore", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ grants: [HELD] }),
    });
    expect(response.status).toBe(401);
    // And nothing came back.
    expect(broker.statusFor("user-a").grants).toEqual([]);
  });

  test("a malformed body is refused, and nothing is created", async () => {
    const { app, broker } = appFor();
    for (const body of [
      {},
      { grants: "nope" },
      { grants: [{ botId: "bot-a", actorId: "user-a" }] },
      { grants: [{ ...HELD, actorId: "" }] },
      { grants: [{ ...HELD, grantId: 7 }] },
    ]) {
      expect((await restore(app, body)).status).toBe(400);
    }
    expect(broker.statusFor("user-a").grants).toEqual([]);
  });

  test("nothing held is a valid answer, not an error", async () => {
    const { app } = appFor();
    const response = await restore(app, { grants: [] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ restored: [] });
  });
});

/**
 * #426 review — the desktop's token is the installation's, so what it presents is a CLAIM.
 *
 * A restored grant reopens a folder for one person and one Bot. Three things have to hold before
 * that is real, and each of these is the one that fails: the person exists and has not been removed,
 * they may use that Bot, and the Bot has not been deleted. In every case nothing is restored and the
 * desktop ends its own copy.
 */
describe("a claim the server cannot place is not restored", () => {
  test("a person this deployment does not have restores nothing", async () => {
    const { app, broker } = appFor(
      "desktop-token",
      {},
      { "bot-a": "someone-else" },
    );

    const response = await restore(app, { grants: [HELD] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ restored: [] });
    expect(broker.statusFor("user-a").grants).toEqual([]);
    // The grant was never created, so it is not there revoked either.
    expect(broker.statusFor("someone-else").grants).toEqual([]);
  });

  test("a person who was removed restores nothing", async () => {
    const { app, broker } = appFor(
      "desktop-token",
      { "user-a": { role: "user", revoked: true } },
      { "bot-a": "user-a" },
    );

    expect(await (await restore(app, { grants: [HELD] })).json()).toEqual({
      restored: [],
    });
    expect(broker.statusFor("user-a").grants).toEqual([]);
  });

  test("somebody else's Bot with no access restores nothing", async () => {
    const { app, broker } = appFor(
      "desktop-token",
      { "user-a": { role: "user", revoked: false } },
      // The Bot exists, and it belongs to another person.
      { "bot-a": "user-b" },
    );

    expect(await (await restore(app, { grants: [HELD] })).json()).toEqual({
      restored: [],
    });
    expect(broker.statusFor("user-a").grants).toEqual([]);
  });

  test("a deleted Bot restores nothing", async () => {
    const { app, broker } = appFor(
      "desktop-token",
      { "user-a": { role: "user", revoked: false } },
      // No such Bot: `canUseBot` says no, as it does for a deleted one.
      {},
    );

    expect(await (await restore(app, { grants: [HELD] })).json()).toEqual({
      restored: [],
    });
    expect(broker.statusFor("user-a").grants).toEqual([]);
  });

  test("an administrator reaches a Bot that is not theirs, as everywhere else", async () => {
    const { app, broker } = appFor(
      "desktop-token",
      { "user-a": { role: "admin", revoked: false } },
      { "bot-a": "user-b" },
    );

    expect(await (await restore(app, { grants: [HELD] })).json()).toEqual({
      restored: ["grant-1"],
    });
    expect(broker.statusFor("user-a").grants.map((g) => g.id)).toEqual([
      "grant-1",
    ]);
  });

  test("one refused claim does not stop the valid ones beside it", async () => {
    const { app, broker } = appFor(
      "desktop-token",
      { "user-a": { role: "user", revoked: false } },
      { "bot-a": "user-a" },
    );

    const response = await restore(app, {
      grants: [HELD, { ...HELD, grantId: "grant-2", botId: "sem-bot" }],
    });
    // Each grant is judged alone: the good one comes back, the other stays ended.
    expect(await response.json()).toEqual({ restored: ["grant-1"] });
    expect(broker.statusFor("user-a").grants.map((g) => g.id)).toEqual([
      "grant-1",
    ]);
  });
});

describe("a server that cannot check people", () => {
  test("without the People store nothing is restored, even a grant that would pass", async () => {
    const broker = createHostAccessBroker();
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/host-access",
      createHostAccessRoutes({
        broker,
        desktopToken: "desktop-token",
        requireUser: async (context, next) => {
          context.set("actor", {
            id: "user-a",
            email: "user@example.test",
            role: "user",
          });
          await next();
        },
        canUseBot: async () => true,
        botName: async () => "Bot A",
      }),
    );

    const response = await restore(app, { grants: [HELD] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ restored: [] });
    expect(broker.statusFor("user-a").grants).toEqual([]);
  });
});
