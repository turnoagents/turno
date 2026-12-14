import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  createCentralInterestForwarder,
  createMemoryOnboardingAboutStore,
} from "../src/onboarding/about-store";
import { createOnboardingRoutes } from "../src/onboarding/routes";
import type { ProfileStore } from "../src/people/profile";
import {
  CREATOR_SKILL_SLUGS,
  ensureCreatorSkillsOnce,
} from "../src/plugins/personal-defaults";

function makeTestApp(options?: {
  forwardInterest?: Parameters<
    typeof createOnboardingRoutes
  >[1]["forwardInterest"];
}) {
  const about = createMemoryOnboardingAboutStore();
  const profile: ProfileStore = {
    read: async () => ({
      mode: "solo",
      focus: [],
      photo: null,
      avatar: null,
      origins: [],
      area: null,
      areaOther: null,
      goals: [],
      goalOther: null,
      updatedAt: null,
    }),
    save: async () => ({
      mode: "solo",
      focus: [],
      photo: null,
      avatar: null,
      origins: [],
      area: null,
      areaOther: null,
      goals: [],
      goalOther: null,
      updatedAt: new Date().toISOString(),
    }),
  };

  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/onboarding",
    createOnboardingRoutes(
      async (context, next) => {
        context.set("actor", {
          id: "user-1",
          email: "ana@empresa.com",
          name: "Ana Silva",
          role: "user",
        });
        await next();
      },
      {
        profile,
        about,
        forwardInterest: options?.forwardInterest,
      },
    ),
  );
  return { app, about };
}

describe("onboarding /about persistence and central interest forwarding (#505, #809)", () => {
  test("saves and reads back segment, usage and wantsBusiness", async () => {
    const { app } = makeTestApp();

    const empty = await app.request("/api/onboarding/about");
    expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({
      about: {
        segment: null,
        usage: null,
        wantsBusiness: false,
      },
    });

    const saved = await app.request("/api/onboarding/about", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        segment: "retail",
        usage: "solo",
        wantsBusiness: false,
      }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      about: {
        segment: "retail",
        usage: "solo",
        wantsBusiness: false,
      },
    });

    const readBack = await app.request("/api/onboarding/about");
    expect(await readBack.json()).toMatchObject({
      about: {
        segment: "retail",
        usage: "solo",
        wantsBusiness: false,
      },
    });
  });

  test("forwards to central ONLY when team or business is selected (fake central)", async () => {
    const received: Array<{ url: string; body: Record<string, unknown> }> = [];
    const forwarder = createCentralInterestForwarder({
      centralUrl: "http://fake-central.local",
      token: () => "fake-token",
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        received.push({
          url: String(url),
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return new Response(JSON.stringify({ ok: true }), { status: 201 });
      }) as typeof fetch,
    });

    const { app } = makeTestApp({ forwardInterest: forwarder });

    // Solo without business -> MUST NOT call central.
    await app.request("/api/onboarding/about", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        segment: "personal",
        usage: "solo",
        wantsBusiness: false,
      }),
    });
    expect(received).toHaveLength(0);

    // Team selected -> calls central and marks synced.
    const teamRes = await app.request("/api/onboarding/about", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        segment: "services",
        usage: "team",
        wantsBusiness: false,
      }),
    });
    expect(teamRes.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual({
      url: "http://fake-central.local/v1/interest",
      body: {
        email: "ana@empresa.com",
        segment: "services",
        usage: "team",
        wantsBusiness: false,
      },
    });
    const teamJson = (await teamRes.json()) as {
      about: { centralSyncedAt: string | null };
    };
    expect(teamJson.about.centralSyncedAt).not.toBeNull();
  });

  test("unreachable central keeps local save and never blocks onboarding", async () => {
    const forwarder = createCentralInterestForwarder({
      centralUrl: "http://unreachable-central.local",
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as typeof fetch,
    });

    const { app, about } = makeTestApp({ forwardInterest: forwarder });
    const res = await app.request("/api/onboarding/about", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        segment: "tech",
        usage: "solo",
        wantsBusiness: true,
      }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      about: { wantsBusiness: boolean; centralSyncedAt: string | null };
    };
    expect(json.about.wantsBusiness).toBe(true);
    expect(json.about.centralSyncedAt).toBeNull();
    expect(await about.listUnsyncedInterest()).toHaveLength(1);
  });
});

describe("creator skills granted once to every agent (#505)", () => {
  test("new agent gets bot-creator and skill-creator once, and revoking bot-creator sticks", async () => {
    const held = new Map<string, Set<string>>();
    const remembered = new Set<string>();
    const grantCalls: Array<{ ref: string; agentId: string }> = [];

    const store = {
      async grant(_kind: "mcp" | "skill", ref: string, agentId: string) {
        grantCalls.push({ ref, agentId });
        const set = held.get(agentId) ?? new Set<string>();
        set.add(ref);
        held.set(agentId, set);
      },
    };
    const deps = {
      skills: async () => [...CREATOR_SKILL_SLUGS, "other-skill"],
      heldSkills: async (agentId: string) => new Set(held.get(agentId) ?? []),
      creatorSkillsGiven: async (agentId: string) => remembered.has(agentId),
      rememberCreatorSkillsGiven: async (agentId: string) => {
        remembered.add(agentId);
      },
    };

    // First pass for a newly created agent grants both creator skills.
    await ensureCreatorSkillsOnce(store, deps, ["new-agent-1"]);
    expect(held.get("new-agent-1")).toEqual(
      new Set(["bot-creator", "skill-creator"]),
    );
    expect(grantCalls).toHaveLength(2);

    // Person turns off `bot-creator` on the agent's page.
    held.get("new-agent-1")?.delete("bot-creator");

    // Subsequent passes never re-grant `bot-creator`.
    await ensureCreatorSkillsOnce(store, deps, ["new-agent-1"]);
    expect(held.get("new-agent-1")?.has("bot-creator")).toBe(false);
    expect(grantCalls).toHaveLength(2);
  });
});
