import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type {
  AgentListPreferences,
  AgentListSave,
} from "@openbot/shared/agent-list-preferences";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { agentListPreferences, users } from "../src/db/schema";
import {
  createAgentListPreferenceRoutes,
  createAgentListPreferenceStore,
} from "../src/agent-list/preferences";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const ownerA = "agent-list-295-owner-a";
const ownerB = "agent-list-295-owner-b";

describe.skipIf(!configured)("agent list preferences (#295)", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const store = createAgentListPreferenceStore(database);
  const roster: Record<string, string[]> = {
    [ownerA]: ["agent-a", "agent-b", "agent-c"],
    [ownerB]: ["agent-a", "agent-b", "agent-c"],
  };
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    const user = context.req.header("x-user") || ownerA;
    context.set("actor", {
      id: user,
      email: `${user}@example.test`,
      name: "Agent list",
      role: "user",
    });
    await next();
  });
  app.route(
    "/api/me/agent-list",
    createAgentListPreferenceRoutes({
      store,
      requireUser: async (_context, next) => next(),
      listAgentIds: async (actor) => roster[actor.id] ?? [],
    }),
  );

  const get = (user = ownerA, workspace = "solo") =>
    app.request(`/api/me/agent-list?workspace=${workspace}`, {
      headers: { "x-user": user },
    });
  const put = (body: unknown, user = ownerA) =>
    app.request("/api/me/agent-list", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-user": user },
      body: JSON.stringify(body),
    });
  const preferencesOf = async (response: Response) =>
    ((await response.json()) as { preferences: AgentListPreferences })
      .preferences;

  const cleanup = async (owner: string) => {
    await database.delete(users).where(eq(users.id, owner));
  };

  beforeAll(async () => {
    for (const owner of [ownerA, ownerB]) {
      await cleanup(owner);
      await database
        .insert(users)
        .values({
          id: owner,
          email: `${owner}@example.test`,
          name: owner,
        })
        .onConflictDoNothing();
    }
  });

  afterAll(async () => {
    for (const owner of [ownerA, ownerB]) await cleanup(owner);
    await database.$client.close();
  });

  const saved: AgentListSave = {
    workspace: "solo",
    sections: [
      {
        id: "section-product",
        name: "Produto",
        collapsed: false,
        agentIds: ["agent-b"],
      },
      {
        id: "section-sales",
        name: "Comercial",
        collapsed: true,
        agentIds: ["agent-c"],
      },
    ],
    order: ["agent-a"],
  };

  test("a person with no saved arrangement reads the roster in order, all in Sem seção", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(await preferencesOf(response)).toEqual({
      workspace: "solo",
      sections: [],
      order: ["agent-a", "agent-b", "agent-c"],
      isDefault: true,
    });
  });

  test("sections and order persist per workspace, folded section included", async () => {
    const response = await put(saved);
    expect(response.status).toBe(200);
    expect(await preferencesOf(response)).toEqual({
      ...saved,
      isDefault: false,
    });

    const reread = await preferencesOf(await get());
    expect(reread).toEqual({ ...saved, isDefault: false });

    const company = await preferencesOf(await get(ownerA, "company"));
    expect(company).toEqual({
      workspace: "company",
      sections: [],
      order: ["agent-a", "agent-b", "agent-c"],
      isDefault: true,
    });
  });

  test("another person does not see the saved arrangement", async () => {
    const other = await preferencesOf(await get(ownerB));
    expect(other.isDefault).toBe(true);
    expect(other.sections).toEqual([]);
    expect(other.order).toEqual(["agent-a", "agent-b", "agent-c"]);
  });

  test("a deleted Bot disappears, a new one arrives at the end of Sem seção, and empty sections stay", async () => {
    await database
      .insert(agentListPreferences)
      .values({
        userId: ownerA,
        workspace: "solo",
        sections: [
          {
            id: "section-product",
            name: "Produto",
            collapsed: false,
            agentIds: ["agent-a", "deleted-agent"],
          },
          {
            id: "section-empty",
            name: "Comercial",
            collapsed: false,
            agentIds: [],
          },
        ],
        order: ["agent-c", "agent-a", "deleted-agent"],
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [agentListPreferences.userId, agentListPreferences.workspace],
        set: {
          sections: [
            {
              id: "section-product",
              name: "Produto",
              collapsed: false,
              agentIds: ["agent-a", "deleted-agent"],
            },
            {
              id: "section-empty",
              name: "Comercial",
              collapsed: false,
              agentIds: [],
            },
          ],
          order: ["agent-c", "agent-a", "deleted-agent"],
          updatedAt: new Date(),
        },
      });
    roster[ownerA]?.push("agent-new");
    try {
      const preferences = await preferencesOf(await get());
      expect(preferences.sections).toEqual([
        {
          id: "section-product",
          name: "Produto",
          collapsed: false,
          agentIds: ["agent-a"],
        },
        {
          id: "section-empty",
          name: "Comercial",
          collapsed: false,
          agentIds: [],
        },
      ]);
      expect(preferences.order).toEqual(["agent-c", "agent-b", "agent-new"]);
    } finally {
      roster[ownerA] = ["agent-a", "agent-b", "agent-c"];
    }
  });

  test("saving filters Bots that are gone and keeps the section's trimmed name", async () => {
    const response = await put({
      workspace: "solo",
      sections: [
        {
          id: "section-product",
          name: "  Produto  ",
          collapsed: true,
          agentIds: ["ghost", "agent-b", "agent-b"],
        },
      ],
      order: ["agent-a", "ghost"],
    });
    expect(response.status).toBe(200);
    expect(await preferencesOf(response)).toEqual({
      workspace: "solo",
      sections: [
        {
          id: "section-product",
          name: "Produto",
          collapsed: true,
          agentIds: ["agent-b"],
        },
      ],
      order: ["agent-a", "agent-c"],
      isDefault: false,
    });
    await database
      .delete(agentListPreferences)
      .where(eq(agentListPreferences.userId, ownerA));
  });

  test("missing workspace, unknown fields, duplicate ids and names, and empty names are refused", async () => {
    const base = { workspace: "solo", sections: [], order: ["agent-a"] };
    const bodies: unknown[] = [
      { ...base, workspace: undefined },
      { ...base, workspace: "team" },
      { ...base, extra: true },
      {
        ...base,
        sections: [
          {
            id: "same",
            name: "One",
            collapsed: false,
            agentIds: [],
          },
          {
            id: "same",
            name: "Two",
            collapsed: false,
            agentIds: [],
          },
        ],
      },
      {
        ...base,
        sections: [
          {
            id: "one",
            name: "Produto",
            collapsed: false,
            agentIds: [],
          },
          {
            id: "two",
            name: "produto",
            collapsed: false,
            agentIds: [],
          },
        ],
      },
      {
        ...base,
        sections: [
          {
            id: "one",
            name: "   ",
            collapsed: false,
            agentIds: [],
          },
        ],
      },
      {
        ...base,
        sections: [
          {
            id: "one",
            name: "x".repeat(41),
            collapsed: false,
            agentIds: [],
          },
        ],
      },
    ];
    for (const body of bodies) {
      const response = await put(body);
      expect(response.status).toBe(400);
    }
    const missing = await app.request("/api/me/agent-list", {
      headers: { "x-user": ownerA },
    });
    expect(missing.status).toBe(400);
  });
});
