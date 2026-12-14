import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  DEFAULT_SIDEBAR_ITEMS,
  DEFAULT_SIDEBAR_SECTIONS,
  SIDEBAR_ITEMS,
  type SidebarItemPreference,
  type SidebarSection,
} from "@openbot/shared/sidebar-preferences";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { sidebarPreferences, users } from "../src/db/schema";
import {
  createSidebarPreferenceRoutes,
  createSidebarPreferenceStore,
} from "../src/sidebar/preferences";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const ownerA = "sidebar-261-owner-a";
const ownerB = "sidebar-261-owner-b";

describe.skipIf(!configured)("sidebar preferences (#261)", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const store = createSidebarPreferenceStore(database);
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    context.set("actor", {
      id: context.req.header("x-user") || ownerA,
      email: `${context.req.header("x-user") || ownerA}@example.test`,
      name: "Sidebar",
      role: "user",
    });
    await next();
  });
  app.route(
    "/api/me/sidebar",
    createSidebarPreferenceRoutes({
      store,
      requireUser: async (_context, next) => next(),
    }),
  );

  const get = (user = ownerA, workspace = "solo") =>
    app.request(`/api/me/sidebar?workspace=${workspace}`, {
      headers: { "x-user": user },
    });
  const put = (body: unknown, user = ownerA) =>
    app.request("/api/me/sidebar", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-user": user },
      body: JSON.stringify(body),
    });
  const reset = (user = ownerA, workspace = "solo") =>
    app.request(`/api/me/sidebar?workspace=${workspace}`, {
      method: "DELETE",
      headers: { "x-user": user },
    });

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

  test("a person with no saved preference reads the default order", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      workspace: string;
      items: SidebarItemPreference[];
      sections: string[];
      isDefault: boolean;
    };
    expect(body).toMatchObject({
      workspace: "solo",
      sections: [...DEFAULT_SIDEBAR_SECTIONS],
      isDefault: true,
    });
    expect(body.items).toEqual([...DEFAULT_SIDEBAR_ITEMS]);
    expect(body.items).toHaveLength(SIDEBAR_ITEMS.length);
  });

  test("a saved order and visibility persist per workspace", async () => {
    const items = [...DEFAULT_SIDEBAR_ITEMS]
      .reverse()
      .map((item) =>
        item.id === "projects"
          ? { ...item, visibility: "when_active" as const }
          : item,
      );
    const sections = [...DEFAULT_SIDEBAR_SECTIONS].reverse();
    const response = await put({ workspace: "solo", items, sections });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      items: SidebarItemPreference[];
      sections: string[];
      isDefault: boolean;
    };
    expect(body.items).toEqual(items);
    expect(body.sections).toEqual(sections);
    expect(body.isDefault).toBe(false);

    const reread = (await (await get()).json()) as {
      items: SidebarItemPreference[];
      sections: string[];
      isDefault: boolean;
    };
    expect(reread.items).toEqual(items);
    expect(reread.sections).toEqual(sections);

    const company = (await (await get(ownerA, "company")).json()) as {
      items: SidebarItemPreference[];
      isDefault: boolean;
    };
    expect(company.isDefault).toBe(true);
    expect(company.items).toEqual([...DEFAULT_SIDEBAR_ITEMS]);
  });

  test("another person and the company workspace do not see the saved arrangement", async () => {
    const other = (await (await get(ownerB)).json()) as {
      isDefault: boolean;
      items: SidebarItemPreference[];
    };
    expect(other.isDefault).toBe(true);
    expect(other.items).toEqual([...DEFAULT_SIDEBAR_ITEMS]);
  });

  test("reset restores the default order and removes the row", async () => {
    const response = await reset();
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      isDefault: boolean;
      items: SidebarItemPreference[];
    };
    expect(body.isDefault).toBe(true);
    expect(body.items).toEqual([...DEFAULT_SIDEBAR_ITEMS]);
    const again = (await (await get()).json()) as { isDefault: boolean };
    expect(again.isDefault).toBe(true);
  });

  test("an old row is reconciled: order kept, new items appended, removed ids dropped", async () => {
    await database.insert(sidebarPreferences).values({
      userId: ownerA,
      workspace: "solo",
      items: [
        { id: "skills", visibility: "when_active" },
        { id: "home", visibility: "more" },
        { id: "removed-item", visibility: "always" },
      ] as unknown as SidebarItemPreference[],
      sections: ["account", "removed-section"] as unknown as SidebarSection[],
      updatedAt: new Date(),
    });
    const response = await get();
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      items: SidebarItemPreference[];
      sections: string[];
      isDefault: boolean;
    };
    expect(body.isDefault).toBe(false);
    expect(body.items.map((item) => item.id)).toEqual([
      "home",
      "tasks",
      "bots",
      "projects",
      "routines",
      "skills",
      "knowledge",
      "connections",
      "settings",
    ]);
    expect(body.items.find((item) => item.id === "skills")?.visibility).toBe(
      "more",
    );
    expect(body.items.map((item) => item.id)).not.toContain("removed-item");
    expect(body.sections).toEqual(["account", "main", "tools", "agents"]);
    await database
      .delete(sidebarPreferences)
      .where(eq(sidebarPreferences.userId, ownerA));
  });

  test("unknown, duplicated, missing and impossible items are refused", async () => {
    const items = [...DEFAULT_SIDEBAR_ITEMS];
    const bodies: unknown[] = [
      { items, sections: [...DEFAULT_SIDEBAR_SECTIONS] },
      { workspace: "team", items, sections: [...DEFAULT_SIDEBAR_SECTIONS] },
      {
        workspace: "solo",
        items: [...items, { id: "unknown", visibility: "always" }],
        sections: [...DEFAULT_SIDEBAR_SECTIONS],
      },
      {
        workspace: "solo",
        items: items.slice(1),
        sections: [...DEFAULT_SIDEBAR_SECTIONS],
      },
      {
        workspace: "solo",
        items: [
          ...items.slice(1),
          { ...items[0], id: items[1]?.id, visibility: "always" },
        ],
        sections: [...DEFAULT_SIDEBAR_SECTIONS],
      },
      {
        workspace: "solo",
        items: items.map((item) =>
          item.id === "skills" ? { ...item, visibility: "when_active" } : item,
        ),
        sections: [...DEFAULT_SIDEBAR_SECTIONS],
      },
      {
        workspace: "solo",
        items,
        sections: ["main", "tools", "agents"],
      },
      {
        workspace: "solo",
        items,
        sections: [...DEFAULT_SIDEBAR_SECTIONS, "extra"],
      },
    ];
    for (const body of bodies) {
      const response = await put(body);
      expect(response.status).toBe(400);
    }
    const missingWorkspace = await get(ownerA, "");
    expect(missingWorkspace.status).toBe(400);
  });
});
