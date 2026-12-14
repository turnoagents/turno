import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { withApprovalContext } from "@openbot/toolkit/continuation";
import { eq, like } from "drizzle-orm";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { createAuditStore } from "../src/audit";
import { createDatabase } from "../src/db/client";
import { skillRevisions, skills, users } from "../src/db/schema";
import { skillProposeTool } from "../src/plugins/skill-propose-tool";
import { skillVersion } from "../src/plugins/skill-version";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Revising a skill without asking (`SKILL-AUTO`), against the real database.
 *
 * The brief's five cases, each one a write that must or must not reach the table:
 *
 * 1. approval off (the default) writes at once and announces the line;
 * 2. approval on asks, and writes nothing until the person says yes;
 * 3. another person's skill is refused;
 * 4. a stale `baseVersion` is refused;
 * 5. undo puts the previous text back, and only while the revision is still current.
 *
 * A sixth holds the part itself, which is what the screen draws after a reload.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);

const suite = randomUUID().slice(0, 8);
const alice = `revision-alice-${suite}`;
const bob = `revision-bob-${suite}`;
const bot = `revision-bot-${suite}`;

const store = createPluginStore({
  database,
  deploymentId: alice,
  auditStore: createAuditStore(database),
  credentials: {} as never,
  encryptionKey: Buffer.alloc(32, 7).toString("base64"),
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  brokerProvider: "composio",
});

const approvals = createApprovalService(createApprovalStore(database));

/** The last thing a revision announced, which is the line the chat draws. */
type Announced = {
  threadId: string;
  part: {
    type: string;
    slug: string;
    title: string;
    version: string;
    previousVersion: string | null;
    at: string;
  };
};

/**
 * One `skills_propose` call in a signed conversation, as the runner makes it.
 *
 * `reviseRequiresApproval` is the deployment's answer: the tool never reads it from the model, which
 * is the property that keeps a Bot from choosing to skip the approval.
 */
async function propose(input: {
  actorId: string;
  botId?: string;
  args: Record<string, unknown>;
  reviseRequiresApproval: boolean;
  announced?: Announced[];
}) {
  const tool = skillProposeTool({
    store,
    auditStore: createAuditStore(database),
    database,
    actorId: input.actorId,
    botId: input.botId ?? bot,
    gate: approvals.gate,
    reviseRequiresApproval: input.reviseRequiresApproval,
    ...(input.announced
      ? {
          onRevised: (event: Announced) => input.announced?.push(event),
        }
      : {}),
  });
  return withApprovalContext(
    {
      runId: randomUUID(),
      threadId: `thread-${suite}`,
      toolCallId: randomUUID(),
      toolName: tool.name,
      args: input.args as Record<string, unknown>,
      messages: [
        { id: "u1", role: "user", content: "Revise that skill of mine." },
      ],
      state: {},
      context: [],
      forwardedProps: {},
    },
    () => tool.execute(input.args),
  );
}

/** The skill as the table holds it right now, or undefined. Read raw, so any owner's is visible. */
async function written(slug: string) {
  const [row] = await database
    .select()
    .from(skills)
    .where(eq(skills.slug, slug))
    .limit(1);
  return row;
}

const write = (slug: string, owner: string, instructions: string) =>
  store.installSkill({
    slug,
    title: slug,
    summary: "",
    instructions,
    ownerUserId: owner,
    by: owner,
  });

beforeAll(async () => {
  for (const id of [alice, bob]) {
    await database
      .insert(users)
      .values({ id, email: `${id}@example.test`, name: id })
      .onConflictDoNothing();
  }
});

afterAll(async () => {
  await database.delete(skills).where(like(skills.slug, `%${suite}%`));
  await database
    .delete(skillRevisions)
    .where(like(skillRevisions.slug, `%${suite}%`));
  await database.delete(users).where(like(users.id, `%${suite}%`));
  await database.$client.close();
});

describe("a revision with approval off", () => {
  /*
   * CHANGED ON PURPOSE (`LEARN-LOOP`, #115, fatia 2). This path used to write and publish the
   * revision at once, with an undo. The rule is now "nothing publishes itself": the revision is
   * stored as a PENDING proposal and announced, and it becomes the skill only when the person
   * accepts it. The undo is still there for an accepted revision; what changed is that a Bot's write
   * is no longer live the moment it happens.
   */
  test("is stored as a proposal, announced, and not yet the skill", async () => {
    const slug = `direct-${suite}`;
    await write(slug, alice, "Original directions");
    const before = await written(slug);
    expect(before).toBeDefined();

    const announced: Announced[] = [];
    const answer = await propose({
      actorId: alice,
      args: {
        slug,
        title: slug,
        summary: "",
        instructions: "Revised directions",
        baseVersion: skillVersion(before!),
      },
      reviseRequiresApproval: false,
      announced,
    });

    expect(JSON.parse(answer as string)).toMatchObject({
      slug,
      status: "proposed",
      previousVersion: skillVersion(before!),
    });
    /*
     * The table holds the PROPOSAL, and the skill a run would be given is still the old one: a
     * pending row is filtered out of every read that offers a skill, so the proposal is announced
     * without being live.
     */
    expect((await written(slug))?.instructions).toBe("Revised directions");
    expect((await written(slug))?.status).toBe("pending");
    // And the line the screen draws was announced exactly once, naming both versions.
    expect(announced).toHaveLength(1);
    expect(announced[0].part).toMatchObject({
      type: "skill_revised",
      slug,
      previousVersion: skillVersion(before!),
    });
    expect(announced[0].part.version).toBe(
      skillVersion((await written(slug))!),
    );
  });

  test("the version it announced is the one the table now holds", async () => {
    const slug = `direct-version-${suite}`;
    await write(slug, alice, "First");
    const announced: Announced[] = [];
    await propose({
      actorId: alice,
      args: {
        slug,
        title: slug,
        summary: "",
        instructions: "Second",
        baseVersion: skillVersion((await written(slug))!),
      },
      reviseRequiresApproval: false,
      announced,
    });
    // A stale version would be refused, so this also proves the part names the row that was written.
    const next = await propose({
      actorId: alice,
      args: {
        slug,
        title: slug,
        summary: "",
        instructions: "Third",
        baseVersion: announced[0].part.version,
      },
      reviseRequiresApproval: false,
    });
    // A proposal again, not a published revision: the rule is the same on the second change.
    expect(JSON.parse(next as string)).toMatchObject({ status: "proposed" });
    expect((await written(slug))?.instructions).toBe("Third");
    expect((await written(slug))?.status).toBe("pending");
  });
});

describe("a revision with approval on", () => {
  test("asks, writes nothing, and stays pending", async () => {
    const slug = `asked-${suite}`;
    await write(slug, alice, "Original directions");
    const before = skillVersion((await written(slug))!);

    const announced: Announced[] = [];
    // The gate suspends the call, so the answer arrives as a thrown request rather than a value.
    await expect(
      propose({
        actorId: alice,
        args: {
          slug,
          title: slug,
          summary: "",
          instructions: "Revised directions",
          baseVersion: before,
        },
        reviseRequiresApproval: true,
        announced,
      }),
    ).rejects.toThrow("waiting for your approval");

    // Nothing was written and nothing was announced.
    expect((await written(slug))?.instructions).toBe("Original directions");
    expect(announced).toHaveLength(0);
  });

  test("does not decide for itself, whatever the model sends", async () => {
    /*
     * The switch is read from the deployment, never from the arguments. A caller that invented an
     * `approve: true` field would be refused by the strict schema, and one that simply claims to be
     * approved still reaches the gate.
     */
    const slug = `asked-strict-${suite}`;
    await write(slug, alice, "Original directions");
    await expect(
      propose({
        actorId: alice,
        args: {
          slug,
          title: slug,
          summary: "",
          instructions: "Sneaky",
          baseVersion: skillVersion((await written(slug))!),
          skipApproval: true,
        },
        reviseRequiresApproval: true,
      }),
    ).resolves.toBe("Refused. Invalid skill proposal.");
    expect((await written(slug))?.instructions).toBe("Original directions");
  });
});

describe("the refusals that keep a revision honest", () => {
  test("another person's private skill is refused and not revealed", async () => {
    /*
     * `listSkills` scopes to the deployment's skills plus the person's own, so Bob's private skill is
     * not in Alice's list at all. The refusal is the same one a name that never existed gets: it must
     * not tell Alice that Bob has a skill by that name.
     */
    const slug = `bobs-${suite}`;
    await write(slug, bob, "Bob's directions");
    const refusal = await propose({
      actorId: alice,
      args: {
        slug,
        title: slug,
        summary: "",
        instructions: "Overwritten by Alice",
        baseVersion: skillVersion((await written(slug))!),
      },
      reviseRequiresApproval: false,
    });
    expect(refusal).toBe(
      "Refused. That skill is no longer available; read the list again.",
    );
    expect((await written(slug))?.instructions).toBe("Bob's directions");
  });

  test("a deployment skill visible to everyone is refused by ownership, in words", async () => {
    // An admin writes one for everybody: everybody sees it, nobody but an admin may edit it.
    const slug = `global-${suite}`;
    await store.installSkill({
      slug,
      title: slug,
      summary: "",
      instructions: "The deployment's directions",
      ownerUserId: null,
      by: alice,
    });
    const refusal = await propose({
      actorId: alice,
      args: {
        slug,
        title: slug,
        summary: "",
        instructions: "Alice's own version",
        baseVersion: skillVersion((await written(slug))!),
      },
      reviseRequiresApproval: false,
    });
    expect(refusal).toBe("Refused. This person cannot edit that skill.");
    expect((await written(slug))?.instructions).toBe(
      "The deployment's directions",
    );
  });

  test("a stale baseVersion is refused, and the newer text stands", async () => {
    const slug = `stale-${suite}`;
    await write(slug, alice, "Original directions");
    const stale = skillVersion((await written(slug))!);
    // Somebody revised it between the read and the proposal.
    await write(slug, alice, "Somebody's newer directions");

    const refusal = await propose({
      actorId: alice,
      args: {
        slug,
        title: slug,
        summary: "",
        instructions: "Stale directions",
        baseVersion: stale,
      },
      reviseRequiresApproval: false,
    });
    expect(refusal).toContain("Read the current skill");
    expect((await written(slug))?.instructions).toBe(
      "Somebody's newer directions",
    );
  });
});

describe("reading a revision", () => {
  test("only the owner reads both texts, including after a later revision", async () => {
    const slug = `read-${suite}`;
    await write(slug, alice, "Original");
    const events: Announced[] = [];
    for (const instructions of ["First revision", "Second revision"]) {
      await propose({
        actorId: alice,
        args: {
          slug,
          title: slug,
          summary: "",
          instructions,
          baseVersion: skillVersion((await written(slug))!),
        },
        reviseRequiresApproval: false,
        announced: events,
      });
    }
    const version = events[0].part.version;
    expect(
      await store.readSkillRevision({ slug, version, actorId: alice }),
    ).toMatchObject({
      previous: { instructions: "Original" },
      current: { instructions: "First revision" },
      version,
    });
    expect(
      await store.readSkillRevision({ slug, version, actorId: bob }),
    ).toBeNull();
    expect(
      await store.readSkillRevision({
        slug,
        version: "missing",
        actorId: alice,
      }),
    ).toBeNull();
    await database
      .update(skills)
      .set({ ownerUserId: bob })
      .where(eq(skills.slug, slug));
    expect(
      await store.readSkillRevision({ slug, version, actorId: alice }),
    ).toBeNull();
  });
});

describe("undoing a revision", () => {
  test("puts the previous text back, and only while the revision is current", async () => {
    const slug = `undo-${suite}`;
    await write(slug, alice, "Original directions");
    const original = skillVersion((await written(slug))!);

    const announced: Announced[] = [];
    await propose({
      actorId: alice,
      args: {
        slug,
        title: slug,
        summary: "",
        instructions: "Revised directions",
        baseVersion: original,
      },
      reviseRequiresApproval: false,
      announced,
    });
    const revision = announced[0].part.version;

    const undone = await store.undoSkillRevision({
      slug,
      version: revision,
      actorId: alice,
      by: alice,
    });
    expect(undone).toMatchObject({ ok: true, previousVersion: original });
    expect((await written(slug))?.instructions).toBe("Original directions");

    // The same revision cannot be undone twice: the skill is no longer the version it produced.
    const again = await store.undoSkillRevision({
      slug,
      version: revision,
      actorId: alice,
      by: alice,
    });
    expect(again.ok).toBe(false);
  });

  test("is refused once a newer revision moved the skill on", async () => {
    const slug = `undo-stale-${suite}`;
    await write(slug, alice, "Original directions");
    const announced: Announced[] = [];
    await propose({
      actorId: alice,
      args: {
        slug,
        title: slug,
        summary: "",
        instructions: "Second",
        baseVersion: skillVersion((await written(slug))!),
      },
      reviseRequiresApproval: false,
      announced,
    });
    // A later revision, made by the person in the screen.
    await write(slug, alice, "Third, made later");

    const refusal = await store.undoSkillRevision({
      slug,
      version: announced[0].part.version,
      actorId: alice,
      by: alice,
    });
    expect(refusal).toMatchObject({ ok: false, reason: "changed-since" });
    expect((await written(slug))?.instructions).toBe("Third, made later");
  });

  test("somebody else's revision is refused, with the text left alone", async () => {
    const slug = `undo-bobs-${suite}`;
    await write(slug, bob, "Bob's original");
    const announced: Announced[] = [];
    await propose({
      actorId: bob,
      args: {
        slug,
        title: slug,
        summary: "",
        instructions: "Bob's revision",
        baseVersion: skillVersion((await written(slug))!),
      },
      reviseRequiresApproval: false,
      announced,
    });

    const refusal = await store.undoSkillRevision({
      slug,
      version: announced[0].part.version,
      actorId: alice,
      by: alice,
    });
    expect(refusal).toMatchObject({ ok: false, reason: "not-yours" });
    expect((await written(slug))?.instructions).toBe("Bob's revision");
  });
});

describe("the revision row", () => {
  test("remembers the text it replaced, so undo needs no earlier snapshot", async () => {
    const slug = `row-${suite}`;
    await write(slug, alice, "Original directions");
    await propose({
      actorId: alice,
      args: {
        slug,
        title: slug,
        summary: "",
        instructions: "Revised directions",
        baseVersion: skillVersion((await written(slug))!),
      },
      reviseRequiresApproval: false,
    });
    const [row] = await database
      .select()
      .from(skillRevisions)
      .where(eq(skillRevisions.slug, slug));
    expect(row?.previousInstructions).toBe("Original directions");
    expect(row?.previousVersion).toBeDefined();
  });

  test("the same revision twice is one row, not two", async () => {
    const slug = `idempotent-${suite}`;
    await write(slug, alice, "Original");
    // The model retries the same call, as it does after a timeout.
    for (const _ of [0, 1])
      await propose({
        actorId: alice,
        args: {
          slug,
          title: slug,
          summary: "",
          instructions: "Revised once",
          baseVersion: skillVersion((await written(slug))!),
        },
        reviseRequiresApproval: false,
      });
    /*
     * The second call is refused, because the first moved the version its baseVersion named. That is
     * the guard working: one accepted revision, one row.
     */
    const rows = await database
      .select()
      .from(skillRevisions)
      .where(eq(skillRevisions.slug, slug));
    expect(rows).toHaveLength(1);
  });
});
