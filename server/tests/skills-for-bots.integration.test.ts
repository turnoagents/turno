// server/tests/skills-for-bots.integration.test.ts
/**
 * `GET /api/plugins/skills-for-bots`: the composer's `/` menu, in one request (#435).
 *
 * WHAT IS ASSERTED is what the menu would draw, and why a Bot is missing from it: a Bot the person
 * cannot use is absent, and so is a skill they may not read. Both come from the same rules the
 * single-Bot route already applies; this test pins that the new route did not grow a second version
 * of them.
 *
 * The store is a stand-in, not the database: these are the route's own decisions (who is asked for,
 * which rows are filtered, what the shape is, where the limit is), and the store's real behaviour is
 * already covered by the routes that use it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { currentEdition, setEdition } from "../src/edition";
import type {
  PluginSkill,
  SkillActor,
} from "../src/plugins/plugin-store/model";
import type { PluginRouteContext } from "../src/plugins/route-groups/context";
import { mountGrantRoutes } from "../src/plugins/route-groups/grants";

const MINE = "agent-mine";
const THEIRS = "agent-theirs";

function skill(slug: string, readable: boolean): PluginSkill {
  return {
    slug,
    title: slug,
    summary: "",
    instructions: "",
    readable,
    tools: [],
  } as unknown as PluginSkill;
}

/** What the route sees of the world: two Bots, one of them somebody else's. */
function routeFor({ listSkillsCalls }: { listSkillsCalls: { count: number } }) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const context = {
    routes,
    // The real router's guard: an authenticated person, which every route here expects.
    requireUser: (async (_c: unknown, next: () => Promise<void>) =>
      next()) as never,
    canUseBot: async (actor: { id: string }, agentId: string) =>
      agentId !== THEIRS || actor.id === "owner-of-theirs",
    canUseApp: async () => true,
    skillActor: () => ({ id: "me", isAdmin: false }) satisfies SkillActor,
    actorEmail: () => "me@example.test",
    shared: undefined,
    composio: undefined,
    store: {
      listSkills: async () => {
        listSkillsCalls.count += 1;
        return [skill("public-skill", true), skill("private-skill", false)];
      },
      listForAgent: async (agentId: string) => ({
        tools: [],
        skills:
          agentId === MINE
            ? [skill("public-skill", true), skill("private-skill", false)]
            : [skill("public-skill", true)],
      }),
      // Everything the other routes in this file may reach for; none of them is called here.
      agentIsRegistered: async () => true,
      agentOwner: async () => "me",
      inspectApp: async () => null,
      listServers: async () => [],
    },
  } as unknown as PluginRouteContext;

  mountGrantRoutes(context);

  // The middleware the real router installs: an authenticated person, and the edition.
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (c, next) => {
    c.set("actor", {
      id: "me",
      email: "me@example.test",
      role: "user",
    } as AppVariables["actor"]);
    await next();
  });
  app.route("/", routes);
  return app;
}

const editionBefore = currentEdition();
afterEach(() => setEdition(editionBefore));

describe("GET /api/plugins/skills-for-bots", () => {
  test("answers the skills of each Bot it may show, and drops the rest", async () => {
    setEdition("team");
    const listSkillsCalls = { count: 0 };
    const app = routeFor({ listSkillsCalls });

    const response = await app.request(
      `/skills-for-bots?ids=${MINE},${THEIRS}`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, { slug: string }[]>;

    // Mine: only the skill this reader may read.
    expect(Object.keys(body)).toEqual([MINE]);
    expect(body[MINE]?.map((entry) => entry.slug)).toEqual(["public-skill"]);
    // Somebody else's Bot is absent, not an error.
    expect(body[THEIRS]).toBeUndefined();
    // The catalogue was read once for the whole request, not once per Bot.
    expect(listSkillsCalls.count).toBe(1);
  });

  test("refuses more than 200 ids, which is a limit rather than a slow answer", async () => {
    setEdition("team");
    const app = routeFor({ listSkillsCalls: { count: 0 } });
    const ids = Array.from({ length: 201 }, (_, index) => `agent-${index}`);
    const response = await app.request(`/skills-for-bots?ids=${ids.join(",")}`);
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error?: string };
    expect(body.error).toContain("200");
  });

  test("an empty question is an empty answer, with no read at all", async () => {
    setEdition("team");
    const listSkillsCalls = { count: 0 };
    const app = routeFor({ listSkillsCalls });
    const response = await app.request("/skills-for-bots");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect(listSkillsCalls.count).toBe(0);
  });
});
