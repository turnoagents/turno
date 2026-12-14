import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database as SqliteDatabase } from "bun:sqlite";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { AgentActor } from "../src/agents/profile-types";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema";
import type { ImportBundle } from "../src/import/bundle";
import { applyBundle } from "../src/import/plan";
import { previewBundle } from "../src/import/preview";
import { createImportRoutes } from "../src/import/preview-routes";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const ownerA = "import-preview-owner-a";
const ownerB = "import-preview-owner-b";
const ownerC = "import-preview-owner-c";
const ANA = "agent_preview_ana";
const BIA = "agent_preview_bia";
const APPLY_ANA = "agent_preview_apply_ana";
const NOW = new Date("2026-11-17T12:00:00.000Z");
const STAGING = mkdtempSync(join(tmpdir(), "import-preview-staging-"));

const message = (
  id: string,
  content: string,
  createdAt: string,
): ImportBundle["channels"][number]["messages"][number] => ({
  id,
  role: "user",
  content,
  createdAt,
});

function fixture(): ImportBundle {
  return {
    format: "turno.bundle",
    version: 1,
    source: { app: "openbot", ref: "openbot", name: "OpenBot" },
    agents: [
      {
        key: "ana",
        id: ANA,
        name: "Ana",
        title: "Pesquisa",
        roleDescription: "Pesquisa",
        instructions: "Instruções da Ana",
        model: null,
        effort: null,
        skills: [],
        routines: [],
        memories: [],
      },
      {
        key: "bia",
        id: BIA,
        name: "Bia",
        title: "Planejamento",
        roleDescription: "Planejamento",
        instructions: "Instruções da Bia",
        model: null,
        effort: null,
        skills: [],
        routines: [],
        memories: [],
      },
    ],
    skills: [],
    channels: [
      {
        key: "thread-inside",
        name: "Ana",
        title: "Dentro da janela",
        agentKeys: ["ana"],
        messages: [
          message(
            "m1",
            "minha chave sk-live-abcdefghijklmnopqrstuvwxyz123456",
            "2026-11-07T09:00:00.000Z",
          ),
          message(
            "m2",
            "token ghp_abcdefghijklmnopqrstuvwxyz0123456789",
            "2026-11-07T09:30:00.000Z",
          ),
          message(
            "m3",
            "password: hunter2 e o resto",
            "2026-11-07T10:00:00.000Z",
          ),
        ],
      },
      {
        key: "thread-edge",
        name: "Ana",
        title: "Na borda",
        agentKeys: ["ana"],
        messages: [message("m4", "borda", "2026-08-19T12:00:00.000Z")],
      },
      {
        key: "thread-old",
        name: "Ana",
        title: "Fora da janela",
        agentKeys: ["ana"],
        messages: [
          message("m5", "antiga 1", "2026-01-02T09:00:00.000Z"),
          message("m6", "antiga 2", "2026-01-02T10:00:00.000Z"),
        ],
      },
      {
        key: "thread-ghost",
        name: "Ninguém",
        title: "Agente ausente",
        agentKeys: ["ghost"],
        messages: [message("m7", "sem agente", "2026-11-01T10:00:00.000Z")],
      },
      {
        key: "thread-group",
        name: "Grupo",
        title: "Conversa de grupo",
        agentKeys: ["ana", "bia"],
        messages: [message("m8", "grupo", "2026-11-01T11:00:00.000Z")],
      },
      {
        key: "thread-empty",
        name: "Ana",
        title: "Sem mensagens",
        agentKeys: ["ana"],
        messages: [],
      },
    ],
    accounts: [{ provider: "openai", label: "OpenAI" }],
    connections: [],
    leftOut: [],
    readers: [],
  };
}

function stage(bundle: ImportBundle, id: string): string {
  const dir = join(STAGING, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "turno.bundle"), JSON.stringify(bundle));
  return id;
}

function applyFixture(): ImportBundle {
  return {
    format: "turno.bundle",
    version: 1,
    source: { app: "openbot", ref: "openbot", name: "OpenBot" },
    agents: [
      {
        key: "apply-ana",
        id: APPLY_ANA,
        name: "Ana Apply",
        title: "Pesquisa",
        roleDescription: "Pesquisa",
        instructions: "Instruções",
        model: null,
        effort: null,
        skills: [],
        routines: [],
        memories: [],
      },
    ],
    skills: [],
    channels: [
      {
        key: "apply-inside",
        name: "Ana Apply",
        title: "Apply dentro",
        agentKeys: ["apply-ana"],
        messages: [
          message(
            "apply-1",
            "dentro",
            new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
          ),
        ],
      },
      {
        key: "apply-outside",
        name: "Ana Apply",
        title: "Apply fora",
        agentKeys: ["apply-ana"],
        messages: [message("apply-2", "fora", "2026-01-02T10:00:00.000Z")],
      },
      {
        key: "apply-empty",
        name: "Ana Apply",
        title: "Apply vazia",
        agentKeys: ["apply-ana"],
        messages: [],
      },
    ],
    accounts: [],
    connections: [],
    leftOut: [],
    readers: [],
  };
}

function largeFixture(): ImportBundle {
  const channels = Array.from({ length: 5_000 }, (_, conversation) => ({
    key: `large-${conversation}`,
    name: "Ana Large",
    title: `Conversa ${conversation}`,
    agentKeys: ["large-ana"],
    messages: Array.from({ length: 24 }, (_, index) =>
      message(
        `large-${conversation}-${index}`,
        "x",
        "2026-11-01T10:00:00.000Z",
      ),
    ),
  }));
  return {
    format: "turno.bundle",
    version: 1,
    source: { app: "openbot", ref: "openbot", name: "OpenBot" },
    agents: [
      {
        key: "large-ana",
        id: "agent_preview_large_ana",
        name: "Ana Large",
        title: "Pesquisa",
        roleDescription: "Pesquisa",
        instructions: "Instruções",
        model: null,
        effort: null,
        skills: [],
        routines: [],
        memories: [],
      },
    ],
    skills: [],
    channels,
    accounts: [],
    connections: [],
    leftOut: [],
    readers: [],
  };
}

function manyExcludedFixture(): ImportBundle {
  return {
    format: "turno.bundle",
    version: 1,
    source: { app: "openbot", ref: "openbot", name: "OpenBot" },
    agents: [
      {
        key: "many-ana",
        id: "agent_preview_many_ana",
        name: "Ana Many",
        title: "Pesquisa",
        roleDescription: "Pesquisa",
        instructions: "Instruções",
        model: null,
        effort: null,
        skills: [],
        routines: [],
        memories: [],
      },
    ],
    skills: [],
    channels: Array.from({ length: 250 }, (_, index) => ({
      key: `old-${index}`,
      name: "Ana Many",
      title: `Antiga ${index}`,
      agentKeys: ["many-ana"],
      messages: [
        message(`old-${index}-1`, "antiga", "2026-01-02T10:00:00.000Z"),
      ],
    })),
    accounts: [],
    connections: [],
    leftOut: [],
    readers: [],
  };
}
describe.skipIf(!configured)("the import dry run with history (#232)", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const actorA: AgentActor = { id: ownerA, role: "user" };
  const actorB: AgentActor = { id: ownerB, role: "user" };
  const actorC: AgentActor = { id: ownerC, role: "admin" };

  const cleanup = async (owner: string) => {
    await database
      .execute(sql`DELETE FROM local_thread WHERE user_id = ${owner}`)
      .catch(() => undefined);
    await database.execute(
      sql`DELETE FROM channels WHERE id IN (SELECT channel_id FROM channel_memberships WHERE user_id = ${owner})`,
    );
    await database.execute(
      sql`DELETE FROM agents WHERE id IN (SELECT agent_id FROM agent_profiles WHERE owner_user_id = ${owner})`,
    );
    await database.delete(users).where(eq(users.id, owner));
  };

  beforeAll(async () => {
    for (const actor of [actorA, actorB, actorC]) await cleanup(actor.id);
    for (const actor of [actorA, actorB, actorC])
      await database
        .insert(users)
        .values({
          id: actor.id,
          email: `${actor.id}@example.test`,
          name: actor.id,
        })
        .onConflictDoNothing();
  });

  afterAll(async () => {
    for (const owner of [ownerA, ownerB, ownerC]) await cleanup(owner);
    rmSync(STAGING, { recursive: true, force: true });
    await database.$client.close();
  });

  test("plans the window, the redactions and the agent of each conversation", async () => {
    const preview = await previewBundle(database, actorA, fixture(), {
      current: NOW,
      historyDays: 90,
    });
    const { plan } = preview;

    expect(plan.history).toMatchObject({
      days: 90,
      cutoff: "2026-08-19T12:00:00.000Z",
      found: { conversations: 6, messages: 8 },
      included: { conversations: 3, messages: 4 },
      excluded: { conversations: 3, messages: 4 },
    });
    expect(plan.secretsRemoved).toBe(3);
    expect(plan.reconnect).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "ai-account",
          provider: "openai",
          connected: false,
        }),
      ]),
    );
    expect(plan.history.excludedConversations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "openbot:thread-old",
          title: "Fora da janela",
          agentKey: "ana",
          agentName: "Ana",
          messages: 2,
          code: "outside_window",
        }),
        expect.objectContaining({
          key: "openbot:thread-ghost",
          title: "Agente ausente",
          agentKey: "ghost",
          agentName: null,
          code: "no_agent",
        }),
        expect.objectContaining({
          key: "openbot:thread-group",
          title: "Conversa de grupo",
          agentKey: "ana",
          agentName: "Ana, Bia",
          code: "group",
        }),
      ]),
    );

    expect(
      plan.byType.find((row) => row.type === "conversation"),
    ).toMatchObject({
      found: 6,
      created: 3,
      updated: 0,
      skipped: 3,
    });
    expect(plan.byType.find((row) => row.type === "message")).toMatchObject({
      found: 8,
      created: 4,
      updated: 0,
      skipped: 4,
    });
    expect(plan.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "conversation",
          key: "openbot:thread-old",
          code: "outside_window",
        }),
        expect.objectContaining({
          kind: "conversation",
          key: "openbot:thread-ghost",
          code: "no_agent",
        }),
        expect.objectContaining({
          kind: "conversation",
          key: "openbot:thread-group",
          code: "group",
        }),
      ]),
    );

    // The preview writes nothing: every agent is still a create.
    expect(plan.agents.every((agent) => agent.action === "create")).toBe(true);
    const [counts] = (await database.execute(sql`
      SELECT count(*)::int AS rows FROM agent_profiles WHERE owner_user_id = ${ownerA}
    `)) as Array<{ rows: number }>;
    expect(counts?.rows).toBe(0);
  });

  test("the sanitized bundle is what an apply writes; excluded conversations stay out", async () => {
    const preview = await previewBundle(database, actorA, fixture(), {
      current: NOW,
      historyDays: 90,
    });
    const inside = preview.bundle.channels.find(
      (channel) => channel.key === "thread-inside",
    );
    expect(inside?.messages.map((entry) => entry.content)).toEqual([
      "minha chave [removido]",
      "token [removido]",
      "password: [removido] e o resto",
    ]);
    // The caller's bundle is not mutated; the apply gets the redacted copy.
    expect(
      fixture().channels.find((channel) => channel.key === "thread-inside")
        ?.messages[0]?.content,
    ).toContain("sk-live-");

    const applied = await applyBundle(
      database,
      actorA,
      preview.bundle,
      preview.plan,
    );
    expect(applied.applied).toBe(true);

    const threads = (await database.execute(sql`
      SELECT id, agent_id, name FROM local_thread WHERE user_id = ${ownerA} ORDER BY name
    `)) as Array<{ id: string; agent_id: string; name: string }>;
    expect(threads).toHaveLength(3);
    expect(threads.map((thread) => thread.agent_id)).toEqual([ANA, ANA, ANA]);
    expect(threads.map((thread) => thread.name)).toEqual([
      "Dentro da janela",
      "Na borda",
      "Sem mensagens",
    ]);

    const runs = (await database.execute(sql`
      SELECT r.messages::text AS messages
      FROM local_thread_run r
      JOIN local_thread t ON t.id = r.thread_id
      WHERE t.user_id = ${ownerA}
      ORDER BY r.created_at
    `)) as Array<{ messages: string }>;
    expect(runs).toHaveLength(3);
    const allMessages = runs.map((run) => run.messages).join("\n");
    expect(allMessages).toContain("[removido]");
    expect(allMessages).not.toContain("sk-live-");
    expect(allMessages).not.toContain("ghp_");
    expect(allMessages).not.toContain("hunter2");

    const [channelCount] = (await database.execute(sql`
      SELECT count(*)::int AS rows
      FROM channels c
      JOIN channel_memberships m ON m.channel_id = c.id
      WHERE m.user_id = ${ownerA}
    `)) as Array<{ rows: number }>;
    expect(channelCount?.rows).toBe(3);
  });

  test("a second preview and a second apply do not duplicate anything", async () => {
    const first = await previewBundle(database, actorA, fixture(), {
      current: NOW,
      historyDays: 90,
    });
    await applyBundle(database, actorA, first.bundle, first.plan);
    const [before] = (await database.execute(sql`
      SELECT
        (SELECT count(*)::int FROM local_thread WHERE user_id = ${ownerA}) AS threads,
        (SELECT count(*)::int FROM local_thread_run r JOIN local_thread t ON t.id = r.thread_id WHERE t.user_id = ${ownerA}) AS runs,
        (SELECT count(*)::int FROM channels c JOIN channel_memberships m ON m.channel_id = c.id WHERE m.user_id = ${ownerA}) AS channels
    `)) as Array<{ threads: number; runs: number; channels: number }>;

    const second = await previewBundle(database, actorA, fixture(), {
      current: NOW,
      historyDays: 90,
    });
    expect(second.plan.history).toEqual(first.plan.history);
    expect(second.plan.secretsRemoved).toBe(3);
    const applied = await applyBundle(
      database,
      actorA,
      second.bundle,
      second.plan,
    );
    expect(applied.created).toBe(0);
    /*
     * `updated` is not asserted to be zero: a second plan can refresh rows whose stored shape
     * differs from the package (instructions go through the profile store after the transaction).
     * What matters is that nothing was created and the row counts did not move.
     */

    const [after] = (await database.execute(sql`
      SELECT
        (SELECT count(*)::int FROM local_thread WHERE user_id = ${ownerA}) AS threads,
        (SELECT count(*)::int FROM local_thread_run r JOIN local_thread t ON t.id = r.thread_id WHERE t.user_id = ${ownerA}) AS runs,
        (SELECT count(*)::int FROM channels c JOIN channel_memberships m ON m.channel_id = c.id WHERE m.user_id = ${ownerA}) AS channels
    `)) as Array<{ threads: number; runs: number; channels: number }>;
    expect(after).toEqual(before);
  });

  test("historyDays 0 keeps only the conversations without messages", async () => {
    const preview = await previewBundle(database, actorA, fixture(), {
      current: NOW,
      historyDays: 0,
    });
    expect(preview.plan.history).toMatchObject({
      days: 0,
      cutoff: null,
      found: { conversations: 6, messages: 8 },
      included: { conversations: 1, messages: 0 },
      excluded: { conversations: 5, messages: 8 },
    });
    expect(preview.plan.secretsRemoved).toBe(0);
    expect(
      preview.plan.history.excludedConversations.map((entry) => entry.code),
    ).toEqual([
      "history_off",
      "history_off",
      "history_off",
      "no_agent",
      "group",
    ]);
    expect(preview.bundle.channels.map((channel) => channel.key)).toEqual([
      "thread-empty",
    ]);
  });

  test("B's preview cannot make A's conversations, and reads none of them", async () => {
    const preview = await previewBundle(database, actorB, fixture(), {
      current: NOW,
      historyDays: 90,
    });
    expect(
      preview.plan.byType.find((row) => row.type === "agent"),
    ).toMatchObject({ created: 0, updated: 0, skipped: 2 });
    expect(
      preview.plan.skipped.filter((entry) => entry.kind === "agent"),
    ).toHaveLength(2);
    expect(
      preview.plan.skipped
        .filter((entry) => entry.kind === "agent")
        .every((entry) => entry.code === "not_yours"),
    ).toBe(true);
    const [counts] = (await database.execute(sql`
      SELECT count(*)::int AS rows FROM local_thread WHERE user_id = ${ownerB}
    `)) as Array<{ rows: number }>;
    expect(counts?.rows).toBe(0);
  });

  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    context.set("actor", {
      id: context.req.header("x-user") || ownerA,
      email: "import-preview@example.test",
      name: "Import Preview",
      role: context.req.header("x-role") === "admin" ? "admin" : "user",
    });
    await next();
  });
  app.route(
    "/api/imports",
    createImportRoutes({
      database,
      requireUser: async (_context, next) => {
        await next();
      },
      stagingDir: STAGING,
    }),
  );

  const preview = (
    body: unknown,
    query = "",
    user = ownerA,
    role: "admin" | "user" = "admin",
  ) =>
    app.request(`/api/imports/preview${query}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-user": user,
        "x-role": role,
      },
      body: JSON.stringify(body),
    });
  const apply = (
    body: unknown,
    user = ownerC,
    role: "admin" | "user" = "admin",
  ) =>
    app.request("/api/imports/apply", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-user": user,
        "x-role": role,
      },
      body: JSON.stringify(body),
    });

  test("the preview returns the summary, the window and the excluded list", async () => {
    const routeFixture = fixture();
    const edge = routeFixture.channels.find(
      (channel) => channel.key === "thread-edge",
    );
    if (edge?.messages[0])
      edge.messages[0].createdAt = new Date(
        Date.now() - 10 * 24 * 60 * 60 * 1000,
      ).toISOString();
    stage(routeFixture, "route-summary");

    const forbidden = await preview(
      { source: { kind: "staged", id: "route-summary" } },
      "",
      ownerA,
      "user",
    );
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({
      code: "import.forbidden",
    });

    const response = await preview({
      source: { kind: "staged", id: "route-summary" },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      counts: Record<string, number>;
      secretsRemoved: number;
      window: { days: number; since: string | null };
      excludedConversations: Array<{ reason: string; id: string }>;
      excludedTotal: number;
      nextAfter: number | null;
    };
    expect(body.counts).toEqual({
      agents: 2,
      skills: 0,
      routines: 0,
      memories: 0,
      conversations: 3,
      messages: 4,
    });
    expect(body.secretsRemoved).toBe(3);
    expect(body.window.days).toBe(90);
    expect(body.window.since).not.toBeNull();
    expect(body.excludedTotal).toBe(3);
    expect(body.excludedConversations).toHaveLength(3);
    expect(body.excludedConversations.map((entry) => entry.reason)).toEqual(
      expect.arrayContaining(["outside_window", "no_agent", "group"]),
    );
    expect(body.nextAfter).toBeNull();
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("minha chave");
    expect(serialized).not.toContain('"items"');
    expect(serialized).not.toContain('"content"');
  });

  test("the local --stage bundle previews by id, not source_unavailable", async () => {
    const source = mkdtempSync(join(tmpdir(), "import-openbot-source-"));
    cpSync(join(import.meta.dir, "fixtures", "openbot"), source, {
      recursive: true,
    });
    const sqlite = new SqliteDatabase(join(source, "openbot.db"));
    sqlite.exec(
      readFileSync(
        join(import.meta.dir, "fixtures", "openbot", "openbot.sql"),
        "utf8",
      ),
    );
    sqlite.close();
    const home = mkdtempSync(join(tmpdir(), "import-openbot-home-"));
    const result = Bun.spawnSync({
      cmd: [
        "bash",
        join(import.meta.dir, "..", "..", "scripts", "import-openbot-vps.sh"),
        "--stage",
        "--local",
        "--source",
        source,
      ],
      env: {
        ...process.env,
        HOME: home,
        TURNO_IMPORT_NOW: "2026-02-15T12:00:00Z",
        TURNO_IMPORT_STAGING_DIR: STAGING,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(0);
    const id = result.stdout
      .toString()
      .match(/bundle_id=([A-Za-z0-9_-]+)/)?.[1];
    expect(id).toBeDefined();
    const response = await preview({ source: { kind: "staged", id } });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      counts: Record<string, number>;
      secretsRemoved: number;
      window: { days: number };
      excludedTotal: number;
    };
    expect(body.counts).toMatchObject({
      agents: 3,
      skills: 1,
      memories: 3,
      conversations: 0,
      messages: 0,
    });
    expect(body.counts.routines).toBeGreaterThan(0);
    expect(body.secretsRemoved).toBe(0);
    expect(body.window.days).toBe(90);
    expect(body.excludedTotal).toBe(2);
    expect(JSON.stringify(body)).not.toContain("source_unavailable");
    rmSync(source, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }, 60_000);

  test("the preview refuses a missing source, a bad id, a missing bundle and an escaping symlink", async () => {
    const noSource = await preview({});
    expect(noSource.status).toBe(400);
    expect(await noSource.json()).toMatchObject({
      code: "import.invalid_source",
    });

    const badId = await preview({
      source: { kind: "staged", id: "../outside" },
    });
    expect(badId.status).toBe(400);
    expect(await badId.json()).toMatchObject({
      code: "import.invalid_source",
    });

    const missing = await preview({
      source: { kind: "staged", id: "not-staged-yet" },
    });
    expect(missing.status).toBe(409);
    expect(await missing.json()).toMatchObject({
      code: "import.source_unavailable",
    });

    const outside = mkdtempSync(join(tmpdir(), "import-preview-outside-"));
    writeFileSync(join(outside, "turno.bundle"), JSON.stringify(fixture()));
    symlinkSync(outside, join(STAGING, "escape"));
    const escaped = await preview({
      source: { kind: "staged", id: "escape" },
    });
    expect(escaped.status).toBe(400);
    expect(await escaped.json()).toMatchObject({
      code: "import.invalid_source",
    });
    rmSync(outside, { recursive: true, force: true });

    const badAfter = await preview(
      { source: { kind: "staged", id: "route-summary" } },
      "?after=abc",
    );
    expect(badAfter.status).toBe(400);
    expect(await badAfter.json()).toMatchObject({ code: "import.invalid" });
  });

  test("the excluded list caps at 200 and pages by after", async () => {
    stage(manyExcludedFixture(), "route-many");
    const first = await preview(
      { source: { kind: "staged", id: "route-many" } },
      "?after=0",
    );
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      counts: Record<string, number>;
      excludedConversations: unknown[];
      excludedTotal: number;
      nextAfter: number | null;
    };
    expect(firstBody.counts).toMatchObject({ conversations: 0, messages: 0 });
    expect(firstBody.excludedTotal).toBe(250);
    expect(firstBody.excludedConversations).toHaveLength(200);
    expect(firstBody.nextAfter).toBe(200);

    const second = await preview(
      { source: { kind: "staged", id: "route-many" } },
      "?after=200",
    );
    const secondBody = (await second.json()) as {
      excludedConversations: unknown[];
      excludedTotal: number;
      nextAfter: number | null;
    };
    expect(secondBody.excludedConversations).toHaveLength(50);
    expect(secondBody.excludedTotal).toBe(250);
    expect(secondBody.nextAfter).toBeNull();
  });

  test("a bundle with 120k messages still answers under 200 KB", async () => {
    stage(largeFixture(), "route-large");
    const response = await preview({
      source: { kind: "staged", id: "route-large" },
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text.length).toBeLessThan(200_000);
    const body = JSON.parse(text) as {
      counts: { conversations: number; messages: number };
    };
    expect(body.counts.conversations).toBe(5_000);
    expect(body.counts.messages).toBe(120_000);
    expect(text).not.toContain('"items"');
    expect(text).not.toContain('"content"');
  });

  test("apply is admin-only, excludes the conversation the person unchecked and does not duplicate", async () => {
    stage(applyFixture(), "route-apply");
    const body = {
      source: { kind: "staged", id: "route-apply" },
      exclude: ["apply-inside"],
    };

    const forbidden = await apply(body, ownerC, "user");
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({
      code: "import.forbidden",
    });

    const first = await apply(body);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      applied: boolean;
      counts: { conversations: number; messages: number };
      created: number;
    };
    expect(firstBody.applied).toBe(true);
    expect(firstBody.counts).toMatchObject({
      conversations: 1,
      messages: 0,
    });
    expect(existsSync(join(STAGING, "route-apply"))).toBe(false);

    const threads = (await database.execute(sql`
      SELECT name FROM local_thread WHERE user_id = ${ownerC} ORDER BY name
    `)) as Array<{ name: string }>;
    expect(threads.map((thread) => thread.name)).toEqual(["Apply vazia"]);
    const [before] = (await database.execute(sql`
      SELECT
        (SELECT count(*)::int FROM local_thread WHERE user_id = ${ownerC}) AS threads,
        (SELECT count(*)::int FROM local_thread_run r JOIN local_thread t ON t.id = r.thread_id WHERE t.user_id = ${ownerC}) AS runs,
        (SELECT count(*)::int FROM channels c JOIN channel_memberships m ON m.channel_id = c.id WHERE m.user_id = ${ownerC}) AS channels
    `)) as Array<{ threads: number; runs: number; channels: number }>;

    stage(applyFixture(), "route-apply");
    const second = await apply(body);
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { created: number };
    expect(secondBody.created).toBe(0);
    const [after] = (await database.execute(sql`
      SELECT
        (SELECT count(*)::int FROM local_thread WHERE user_id = ${ownerC}) AS threads,
        (SELECT count(*)::int FROM local_thread_run r JOIN local_thread t ON t.id = r.thread_id WHERE t.user_id = ${ownerC}) AS runs,
        (SELECT count(*)::int FROM channels c JOIN channel_memberships m ON m.channel_id = c.id WHERE m.user_id = ${ownerC}) AS channels
    `)) as Array<{ threads: number; runs: number; channels: number }>;
    expect(after).toEqual(before);
  });

  test("a package above the configured ceiling is refused before reading", async () => {
    stage(applyFixture(), "route-too-big");
    const limited = new Hono<{ Variables: AppVariables }>();
    limited.use("*", async (context, next) => {
      context.set("actor", {
        id: ownerA,
        email: "limited@example.test",
        name: "Limited",
        role: "admin",
      });
      await next();
    });
    limited.route(
      "/api/imports",
      createImportRoutes({
        database,
        requireUser: async (_context, next) => next(),
        stagingDir: STAGING,
        stagingMaxBytes: 50,
      }),
    );
    const response = await limited.request("/api/imports/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        source: { kind: "staged", id: "route-too-big" },
      }),
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({
      code: "import.too_large",
    });
  });

  test("a lock in the database stops a second apply", async () => {
    stage(applyFixture(), "route-locked");
    await database.execute(sql`
      UPDATE users
      SET preferences = coalesce(preferences, '{}'::jsonb) ||
        '{"importInProgressAt":"2099-01-01T00:00:00.000Z"}'::jsonb
      WHERE id = ${ownerC}
    `);
    const blocked = await apply({
      source: { kind: "staged", id: "route-locked" },
    });
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({
      code: "import.in_progress",
    });
    await database.execute(sql`
      UPDATE users
      SET preferences = coalesce(preferences, '{}'::jsonb) - 'importInProgressAt'
      WHERE id = ${ownerC}
    `);
  });
});
