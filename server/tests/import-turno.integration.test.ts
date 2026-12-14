import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "bun";
import { and, eq, sql } from "drizzle-orm";
import fc from "fast-check";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  approvalRules,
  personalMemories,
  routines,
  skills,
  users,
} from "../src/db/schema";
import {
  BundleError,
  type ImportBundle,
  readAgenteschat,
  readGrok,
  readOpenBotFile,
  readOpenBotManifest,
  readTurnoBundle,
} from "../src/import/bundle";
import { applyBundle, exportTurno, planBundle } from "../src/import/plan";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const FIXTURES = join(import.meta.dir, "fixtures", "import");
const ANA = "agent_f3_ana";
const BIA = "agent_f3_bia";
const GROK = "agent_grok_scout-f3";
const ownerA = "import-f3-owner-a";
const ownerB = "import-f3-owner-b";
const ownerC = "import-f3-owner-c";
const ownerD = "import-232-owner-d";

const openbot = () => readOpenBotFile(join(FIXTURES, "openbot-transfer.json"));
const grok = () =>
  readGrok(readFileSync(join(FIXTURES, "grok-dirty.txt"), "utf8"));

describe.skipIf(!configured)("the Turno importer, package 1 (#232)", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const profileStore = createAgentProfileStore(
    database,
    undefined,
    undefined,
    {},
  );
  const actorA: AgentActor = { id: ownerA, role: "user" };
  const actorB: AgentActor = { id: ownerB, role: "user" };
  const actorC: AgentActor = { id: ownerC, role: "user" };
  const actorD: AgentActor = { id: ownerD, role: "user" };

  beforeAll(async () => {
    for (const actor of [actorA, actorB, actorC, actorD])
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
    for (const owner of [ownerA, ownerB, ownerC, ownerD]) {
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
    }
    await database.$client.close();
  });

  test("OpenBot transfer plans, applies, updates and does not duplicate", async () => {
    const bundle = openbot();
    expect(bundle.agents).toHaveLength(2);
    expect(bundle.accounts.map((account) => account.provider)).toContain(
      "opencode-go",
    );
    const plan = await planBundle(database, actorA, bundle);
    expect(plan.byType.find((row) => row.type === "agent")).toMatchObject({
      found: 2,
      created: 2,
      updated: 0,
    });
    expect(plan.byType.find((row) => row.type === "routine")).toMatchObject({
      found: 2,
      created: 2,
    });
    expect(plan.byType.find((row) => row.type === "memory")).toMatchObject({
      found: 1,
      created: 1,
    });
    expect(plan.agents.find((agent) => agent.id === ANA)?.awaitingAccount).toBe(
      true,
    );
    const applied = await applyBundle(database, actorA, bundle, plan);
    expect(applied.created).toBeGreaterThan(0);
    const [profile] = await database
      .select()
      .from(agentProfiles)
      .where(eq(agentProfiles.agentId, ANA));
    expect(profile?.ownerUserId).toBe(ownerA);
    expect(profile?.roleDescription).toContain("Ana pesquisa");
    expect((await profileStore.get(actorA, ANA))?.instructions).toContain(
      "Você é a Ana",
    );
    const [routine] = await database
      .select()
      .from(routines)
      .where(
        and(
          eq(routines.ownerUserId, ownerA),
          eq(routines.delegationKey, "openbot:agent_f3_ana:reuniao-semanal"),
        ),
      );
    expect(routine?.cron).toBe("30 9 * * 1");
    expect(routine?.timezone).toBe("America/Sao_Paulo");
    expect(routine?.nextRunAt.getTime()).toBeGreaterThan(Date.now());
    const memories = await database
      .select()
      .from(personalMemories)
      .where(eq(personalMemories.ownerUserId, ownerA));
    expect(memories).toHaveLength(1);
    expect(memories[0]?.formedByAgentId).toBe(ANA);
    expect(
      (await database.select().from(skills)).filter(
        (skill) => skill.ownerUserId === ownerA,
      ),
    ).toHaveLength(1);
    expect(
      (await database.select().from(approvalRules)).filter(
        (rule) => rule.botId === ANA || rule.botId === BIA,
      ),
    ).toHaveLength(0);

    const counts = async () => ({
      profiles: (
        await database
          .select()
          .from(agentProfiles)
          .where(eq(agentProfiles.ownerUserId, ownerA))
      ).length,
      skills: (
        await database
          .select()
          .from(skills)
          .where(eq(skills.ownerUserId, ownerA))
      ).length,
      routines: (
        await database
          .select()
          .from(routines)
          .where(eq(routines.ownerUserId, ownerA))
      ).length,
      memories: (
        await database
          .select()
          .from(personalMemories)
          .where(eq(personalMemories.ownerUserId, ownerA))
      ).length,
    });
    const before = await counts();
    await applyBundle(database, actorA, bundle, plan);
    expect(await counts()).toEqual(before);

    const changed: ImportBundle = structuredClone(bundle);
    const ana = changed.agents.find((agent) => agent.id === ANA);
    if (ana) ana.instructions = "Você é a Ana. A nova instrução é esta.";
    const updatePlan = await planBundle(database, actorA, changed);
    expect(updatePlan.agents.find((agent) => agent.id === ANA)?.action).toBe(
      "update",
    );
    expect(updatePlan.byType.find((row) => row.type === "agent")?.updated).toBe(
      1,
    );
    await applyBundle(database, actorA, changed, updatePlan);
    expect((await profileStore.get(actorA, ANA))?.instructions).toContain(
      "nova instrução",
    );

    const extra = structuredClone(changed);
    extra.agents[0]?.memories.push({
      key: "excluida",
      content: "Esta memória foi desmarcada.",
      createdAt: null,
    });
    const extraPlan = await planBundle(database, actorA, extra);
    await applyBundle(database, actorA, extra, extraPlan, {
      exclude: new Set(["openbot:agent_f3_ana:excluida"]),
    });
    const rows = await database
      .select()
      .from(personalMemories)
      .where(eq(personalMemories.ownerUserId, ownerA));
    expect(
      rows.some((row) => row.externalId === "openbot:agent_f3_ana:excluida"),
    ).toBe(false);
  }, 60_000);

  test("an imported routine is born off, and no later import changes what the person set (#232)", async () => {
    // Agent ids are global and ANA already belongs to owner A, so owner D imports its own copy.
    const ANA_D = "agent_232_ana";
    // The routine's delegation key is read from the original agent id, so it keeps ANA's prefix.
    const routineKey = "openbot:agent_f3_ana:reuniao-semanal";
    const setEnabled = (enabled: boolean) =>
      database
        .update(routines)
        .set({ enabled })
        .where(
          and(
            eq(routines.ownerUserId, ownerD),
            eq(routines.delegationKey, routineKey),
          ),
        );
    const current = async () => {
      const [row] = await database
        .select({ enabled: routines.enabled })
        .from(routines)
        .where(
          and(
            eq(routines.ownerUserId, ownerD),
            eq(routines.delegationKey, routineKey),
          ),
        );
      return row?.enabled;
    };
    const importBundle = async (source: ImportBundle) => {
      const plan = await planBundle(database, actorD, source);
      await applyBundle(database, actorD, source, plan);
    };
    // Start from a clean slate for this owner, so the first import below really creates the routine.
    await database.delete(routines).where(eq(routines.ownerUserId, ownerD));
    const bundle = openbot();
    for (const agent of bundle.agents) if (agent.id === ANA) agent.id = ANA_D;
    expect(
      bundle.agents.find((agent) => agent.id === ANA_D)?.routines[0]?.enabled,
    ).toBe(true);

    // A new routine is born off, even though OpenBot says it is on.
    await importBundle(bundle);
    expect(await current()).toBe(false);

    // The person turns it on in Turno. A later import, with OpenBot still saying on, keeps it on.
    await setEnabled(true);
    await importBundle(bundle);
    expect(await current()).toBe(true);

    // OpenBot now says it is paused. The person's choice still stands.
    const paused = structuredClone(bundle);
    const pausedAna = paused.agents.find((agent) => agent.id === ANA_D);
    if (pausedAna?.routines[0]) pausedAna.routines[0].enabled = false;
    await importBundle(paused);
    expect(await current()).toBe(true);

    // The other way round: the person turns it off, and an import that says on does not turn it on.
    await setEnabled(false);
    await importBundle(bundle);
    expect(await current()).toBe(false);
  }, 60_000);

  test("a Grok Bot dirty reply is read, keyed by name and idempotent", async () => {
    const bundle = grok();
    expect(bundle.source).toEqual({
      app: "grok-bot",
      ref: "grok-bot",
      name: "Grok Bot",
    });
    expect(bundle.agents).toHaveLength(1);
    const agent = bundle.agents[0];
    expect(agent?.id).toBe(GROK);
    expect(agent?.skills).toHaveLength(1);
    expect(agent?.routines[0]?.cron).toBe("0 8 * * 1-5");
    expect(agent?.memories).toHaveLength(2);
    expect(bundle.connections).toContain("Gmail");
    const plan = await planBundle(database, actorC, bundle);
    expect(plan.agents[0]?.action).toBe("create");
    await applyBundle(database, actorC, bundle, plan);
    expect((await profileStore.get(actorC, GROK))?.name).toBe("Scout F3");
    const before = (
      await database
        .select()
        .from(personalMemories)
        .where(eq(personalMemories.ownerUserId, ownerC))
    ).length;
    const second = await planBundle(database, actorC, bundle);
    expect(second.agents[0]?.action).toBe("same");
    await applyBundle(database, actorC, bundle, second);
    expect(
      (
        await database
          .select()
          .from(personalMemories)
          .where(eq(personalMemories.ownerUserId, ownerC))
      ).length,
    ).toBe(before);
  });

  test("the older Grok formats are read too", () => {
    for (const format of ["openmaus.grok/1", "grokbot-bundle/v1"]) {
      const bundle = readGrok(
        JSON.stringify({
          format,
          version: 1,
          bots: [
            {
              name: "Old",
              instructions: "Você é o Old.",
              memories: ["Uma memória."],
            },
          ],
        }),
      );
      expect(bundle.agents[0]?.name).toBe("Old");
      expect(bundle.agents[0]?.memories[0]?.content).toBe("Uma memória.");
    }
  });

  test("the Grok reader also accepts an OpenBot manifest", () => {
    const bundle = readGrok(
      readFileSync(join(FIXTURES, "openbot-transfer.json"), "utf8"),
    );
    expect(bundle.source.app).toBe("openbot");
    expect(bundle.agents).toHaveLength(2);
  });

  test("an openbot-agent-import manifest shares the transfer reader", () => {
    const source = JSON.parse(
      readFileSync(join(FIXTURES, "openbot-transfer.json"), "utf8"),
    ) as Record<string, unknown>;
    source.format = "openbot-agent-import";
    const bundle = readOpenBotManifest(
      new Map([
        [
          "openbot-import.json",
          new TextEncoder().encode(JSON.stringify(source)),
        ],
      ]),
    );
    expect(bundle.agents).toHaveLength(2);
    expect(bundle.source.app).toBe("openbot");
  });

  test("the agentes.chat bundle is read from its schema", () => {
    const bundle = readAgenteschat(
      JSON.parse(readFileSync(join(FIXTURES, "agenteschat.json"), "utf8")),
    );
    expect(bundle.source.app).toBe("agentes-chat");
    expect(bundle.agents[0]?.name).toBe("Ana");
    expect(bundle.agents[0]?.skills[0]?.slug).toBe("brief");
    expect(bundle.agents[0]?.routines[0]?.cron).toBe("0 8 * * 1-5");
    expect(bundle.agents[0]?.memories[0]?.content).toContain("briefs");
    expect(bundle.channels[0]?.agentKeys).toEqual(["ana"]);
  });

  test("our prompt's turno.bundle is read as a Grok reply", () => {
    const bundle = readGrok(
      readFileSync(join(FIXTURES, "grok-turno-dirty.txt"), "utf8"),
    );
    expect(bundle.source.ref).toBe("grok-bot");
    expect(bundle.agents[0]?.id).toBe("agent_grok_ana");
    expect(bundle.agents[0]?.memories[0]?.content).toContain("briefs");
  });

  test("a credential-looking reply is refused whole", () => {
    expect(() =>
      readGrok(readFileSync(join(FIXTURES, "grok-secret.txt"), "utf8")),
    ).toThrow(BundleError);
    try {
      readGrok(readFileSync(join(FIXTURES, "grok-secret.txt"), "utf8"));
    } catch (error) {
      expect((error as BundleError).code).toBe("secret_like");
    }
  });

  test("B cannot plan over A's rows, and a planted secret never reaches the plan", async () => {
    const base = openbot();
    await applyBundle(
      database,
      actorA,
      base,
      await planBundle(database, actorA, base),
    );
    const planB = await planBundle(database, actorB, base);
    expect(planB.agents).toHaveLength(0);
    expect(planB.skipped.some((item) => item.code === "not_yours")).toBe(true);
    expect(await profileStore.get(actorB, ANA)).toBeNull();

    const secretBundle: ImportBundle = structuredClone(base);
    secretBundle.agents[0]?.memories.push({
      key: "planted",
      content: "api_key: sk-live-THIS-MUST-NEVER-APPEAR",
      createdAt: null,
    });
    const plan = await planBundle(database, actorA, secretBundle);
    expect(plan.secretsSkipped).toBeGreaterThan(0);
    expect(JSON.stringify(plan)).not.toContain(
      "sk-live-THIS-MUST-NEVER-APPEAR",
    );
    await applyBundle(database, actorA, secretBundle, plan);
    const rows = await database
      .select()
      .from(personalMemories)
      .where(eq(personalMemories.ownerUserId, ownerA));
    expect(JSON.stringify(rows)).not.toContain(
      "sk-live-THIS-MUST-NEVER-APPEAR",
    );
  });

  test("a malicious .zip is refused before any file is read", () => {
    const dir = mkdtempSync(join(tmpdir(), "import-f3-zip-"));
    const pathTraversal = join(dir, "path.zip");
    const symlink = join(dir, "link.zip");
    const bomb = join(dir, "bomb.zip");
    const script = `import zipfile
z = zipfile.ZipFile(${JSON.stringify(pathTraversal)}, 'w')
z.writestr('../evil', 'x')
z.close()
z = zipfile.ZipFile(${JSON.stringify(symlink)}, 'w')
info = zipfile.ZipInfo('agents/main/SKILL.md')
info.external_attr = 0o120777 << 16
z.writestr(info, 'x')
z.close()
z = zipfile.ZipFile(${JSON.stringify(bomb)}, 'w')
z.writestr('openbot-transfer.json', 'x' * (9 * 1024 * 1024))
z.close()`;
    const created = spawnSync({
      cmd: ["python3", "-c", script],
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(created.exitCode).toBe(0);
    expect(() => readOpenBotFile(pathTraversal)).toThrow(BundleError);
    expect(() => readOpenBotFile(symlink)).toThrow(BundleError);
    expect(() => readOpenBotFile(bomb)).toThrow(BundleError);
  });

  test("Turno export round-trips, with history when asked", async () => {
    const plain = await exportTurno(database, actorA);
    const parsed = readTurnoBundle(JSON.parse(JSON.stringify(plain)));
    expect(parsed.agents.map((agent) => agent.id)).toEqual(
      plain.agents.map((agent) => agent.id),
    );
    expect(parsed.skills.map((skill) => skill.slug).sort()).toEqual(
      plain.skills.map((skill) => skill.slug).sort(),
    );
    expect(parsed.agents.find((agent) => agent.id === ANA)?.instructions).toBe(
      plain.agents.find((agent) => agent.id === ANA)?.instructions,
    );

    const history: ImportBundle = {
      format: "turno.bundle",
      version: 1,
      source: { app: "turno", ref: "turno", name: "Turno" },
      agents: [
        {
          key: "hist",
          id: "agent_hist",
          name: "Histórico",
          title: "Teste",
          roleDescription: "Teste de histórico.",
          instructions: "Responda.",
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
          key: "channel-hist",
          name: "Histórico",
          title: "Conversa importada",
          agentKeys: ["hist"],
          messages: [
            {
              id: "h1",
              role: "user",
              content: "Primeira pergunta",
              createdAt: "2026-01-01T10:00:00Z",
            },
            {
              id: "h2",
              role: "assistant",
              content: "Primeira resposta",
              createdAt: "2026-01-01T10:01:00Z",
            },
          ],
        },
      ],
      accounts: [],
      connections: [],
      leftOut: [],
      readers: [],
    };
    const plan = await planBundle(database, actorB, history);
    await applyBundle(database, actorB, history, plan);
    const withHistory = await exportTurno(database, actorB, {
      withHistory: true,
    });
    const channel = withHistory.channels.find(
      (item) =>
        item.key.startsWith("channel_import_") || item.key === "channel-hist",
    );
    expect(channel).toBeDefined();
    expect(channel?.messages.map((message) => message.content)).toEqual([
      "Primeira pergunta",
      "Primeira resposta",
    ]);
  });
});

describe("the import package round-trips", () => {
  test("messages keep their order and text through JSON", () => {
    const message = fc.record({
      id: fc.uuid(),
      role: fc.constantFrom("user", "assistant"),
      content: fc.string(),
      createdAt: fc.option(fc.string(), { nil: null }),
    });
    fc.assert(
      fc.property(fc.array(message, { maxLength: 40 }), (messages) => {
        const bundle: ImportBundle = {
          format: "turno.bundle",
          version: 1,
          source: { app: "turno", ref: "turno", name: "Turno" },
          agents: [],
          skills: [],
          channels: [
            {
              key: "c",
              name: "c",
              title: "c",
              agentKeys: [],
              messages:
                messages as ImportBundle["channels"][number]["messages"],
            },
          ],
          accounts: [],
          connections: [],
          leftOut: [],
          readers: [],
        };
        const parsed = readTurnoBundle(JSON.parse(JSON.stringify(bundle)));
        expect(
          parsed.channels[0]?.messages.map((item) => [item.role, item.content]),
        ).toEqual(messages.map((item) => [item.role, item.content]));
      }),
      { numRuns: 100 },
    );
  });
});
