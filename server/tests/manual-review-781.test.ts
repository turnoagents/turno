import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { refineFocus } from "@openbot/shared/learning";
import { eq, inArray } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { skillRevisions, skills as skillsTable, users } from "../src/db/schema";
import { createEmailRateLimiter } from "../src/email/rate-limit";
import {
  createManualSkillReview,
  type ManualReviewInput,
  type ManualReviewLearning,
  type ManualReviewReport,
  manualReviewPrompt,
  parseReviewChanges,
  type ReviewMessage,
} from "../src/learning/manual-review";
import { createManualReviewRoutes } from "../src/learning/manual-review-routes";
import {
  PluginRefusedError,
  type SkillRecord,
} from "../src/plugins/plugin-store/model";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #781: a person asks for a review of one conversation, now.
 *
 * The model is a fake, the transcript is a fixture and the store remembers what it was asked to
 * write. What is proved is the boundary, not the wording: the focus reaches the prompt, an existing
 * skill is revised rather than duplicated, the write is always PENDING, learning off calls no
 * model, and another person's conversation is not found.
 */

const ACTOR = { id: "person-1", email: "ada@example.com" };

function skill(over: Partial<SkillRecord> = {}): SkillRecord {
  return {
    id: "monthly-close",
    slug: "monthly-close",
    ownerUserId: ACTOR.id,
    title: "Monthly close",
    summary: "Close the month",
    instructions: "1. Open the ledger.\n2. Reconcile every account.",
    readable: true,
    status: "active",
    origin: "yours",
    installedBy: ACTOR.id,
    grantedTo: [],
    tools: [],
    ...over,
  };
}

function learning(
  over: Partial<Awaited<ReturnType<ManualReviewLearning["read"]>>> = {},
): ManualReviewLearning {
  return {
    read: async () => ({
      enabled: true,
      defaultTarget: { containerId: "personal" },
      agents: {},
      ...over,
    }),
  };
}

const TRANSCRIPT: ReviewMessage[] = [
  { role: "user", content: "Close August and put the totals at the top." },
  { role: "assistant", content: "I moved the totals row to the top." },
];

function service(options: {
  answer?: string;
  skills?: SkillRecord[];
  learning?: ManualReviewLearning;
  complete?: (prompt: string) => Promise<string>;
}) {
  const installs: Array<Record<string, unknown>> = [];
  const revisions: Array<Record<string, unknown>> = [];
  const prompts: string[] = [];
  const review = createManualSkillReview({
    complete: async (prompt) => {
      prompts.push(prompt);
      return options.complete
        ? options.complete(prompt)
        : (options.answer ?? "");
    },
    learning: options.learning ?? learning(),
    transcript: { getThreadMessages: async () => ({ messages: TRANSCRIPT }) },
    store: {
      listSkills: async () => options.skills ?? [skill()],
      installSkill: async (input) => {
        installs.push(input);
      },
    },
    database: {} as never,
    recordRevision: async (input) => {
      revisions.push(input as unknown as Record<string, unknown>);
      return {
        slug: input.next.slug,
        version: "v2",
        previousVersion: "v1",
        createdAt: new Date(),
      };
    },
  });
  return { review, installs, revisions, prompts };
}

describe("the /refine command", () => {
  test("carries the focus, and only when it is the whole command", () => {
    expect(refineFocus("/refine")).toBe("");
    expect(refineFocus("/refine the totals row")).toBe("the totals row");
    expect(refineFocus("please /refine this")).toBeNull();
    expect(refineFocus("/refinery hours")).toBeNull();
    expect(refineFocus("Refine the copy")).toBeNull();
  });
});

describe("the review prompt and the answer", () => {
  test("the focus is sent as data and the rules above it stay", () => {
    const prompt = manualReviewPrompt({
      transcript: "user: close the month",
      skills: [skill()],
      focus: "the totals row",
      agentId: "agent-1",
    });
    expect(prompt).toContain("<focus>\nthe totals row\n</focus>");
    expect(prompt).toContain("Never publish anything");
    expect(prompt).toContain("monthly-close");
  });

  test("a create that names an existing skill becomes a revision of it", () => {
    const { changes } = parseReviewChanges(
      JSON.stringify({
        changes: [
          {
            action: "create",
            slug: "monthly-close",
            title: "Monthly close",
            summary: "Close the month",
            instructions:
              "1. Open the ledger.\n2. Reconcile every account.\n3. Totals on top.",
            gist: "Totals on top",
          },
        ],
        note: "one change",
      }),
      [skill()],
    );
    expect(changes).toHaveLength(1);
    expect(changes[0]?.action).toBe("update");
    expect(changes[0]?.slug).toBe("monthly-close");
  });

  test("an action other than create or update is refused, even for a shown skill", () => {
    const { changes } = parseReviewChanges(
      JSON.stringify({
        changes: [
          {
            action: "delete",
            slug: "monthly-close",
            title: "Monthly close",
            summary: "",
            instructions: "gone",
            gist: "delete",
          },
        ],
      }),
      [skill()],
    );
    expect(changes).toEqual([]);
  });

  test("an update of a skill that was not shown is refused", () => {
    const { changes } = parseReviewChanges(
      JSON.stringify({
        changes: [
          {
            action: "update",
            slug: "not-shown",
            title: "Not shown",
            summary: "",
            instructions: "Do something.",
            gist: "nope",
          },
        ],
      }),
      [skill()],
    );
    expect(changes).toEqual([]);
  });
});

describe("the local reviewer", () => {
  test("a focus guides the review and the proposal is written PENDING, never published", async () => {
    const { review, installs, prompts } = service({
      answer: JSON.stringify({
        changes: [
          {
            action: "create",
            slug: "monthly-totals",
            title: "Monthly totals",
            summary: "Close the month with totals first",
            instructions: "1. Open the ledger.\n2. Put totals at the top.",
            gist: "Totals first",
          },
        ],
        note: "one skill",
      }),
    });
    const report = await review({
      actor: ACTOR,
      channel: { id: "channel-1", threadId: "thread-1", agentIds: ["agent-1"] },
      focus: "the totals row",
    });
    expect(report.state).toBe("proposed");
    expect(prompts[0]).toContain("<focus>\nthe totals row\n</focus>");
    expect(installs).toHaveLength(1);
    expect(installs[0]).toMatchObject({
      slug: "monthly-totals",
      status: "pending",
      ownerUserId: ACTOR.id,
    });
  });

  test("an existing skill is revised with the text that was shown, and the undo row is written", async () => {
    const { review, installs, revisions } = service({
      answer: JSON.stringify({
        changes: [
          {
            action: "update",
            slug: "monthly-close",
            title: "Monthly close",
            summary: "Close the month",
            instructions:
              "1. Open the ledger.\n2. Reconcile every account.\n3. Totals on top.",
            gist: "Totals on top",
          },
        ],
        note: "updated",
      }),
    });
    const report = await review({
      actor: ACTOR,
      channel: { id: "channel-1", threadId: "thread-1", agentIds: ["agent-1"] },
    });
    expect(report.state).toBe("proposed");
    expect(revisions).toHaveLength(1);
    expect(revisions[0]).toMatchObject({
      previous: expect.objectContaining({ slug: "monthly-close" }),
      threadId: "thread-1",
    });
    expect(installs[0]).toMatchObject({
      slug: "monthly-close",
      status: "pending",
      expected: expect.objectContaining({ kind: "revision" }),
    });
  });

  test("learning off answers with the reason and calls no model", async () => {
    let called = false;
    const { review } = service({
      learning: learning({ enabled: false }),
      complete: async () => {
        called = true;
        return "{}";
      },
    });
    const report = await review({
      actor: ACTOR,
      channel: { id: "channel-1", threadId: "thread-1", agentIds: ["agent-1"] },
    });
    expect(report).toMatchObject({ state: "skipped", reason: "learning-off" });
    expect(called).toBe(false);
  });

  test("a Bot with no Learning target is as off as the switch", async () => {
    let called = false;
    const { review } = service({
      learning: learning({ defaultTarget: null }),
      complete: async () => {
        called = true;
        return "{}";
      },
    });
    expect(
      await review({
        actor: ACTOR,
        channel: {
          id: "channel-1",
          threadId: "thread-1",
          agentIds: ["agent-1"],
        },
      }),
    ).toMatchObject({ state: "skipped", reason: "learning-off" });
    expect(called).toBe(false);
  });

  test("the proposal belongs to the person who asked", async () => {
    const { review, installs } = service({
      answer: JSON.stringify({
        changes: [
          {
            action: "create",
            slug: "mine",
            title: "Mine",
            summary: "",
            instructions: "Only mine.",
            gist: "mine",
          },
        ],
      }),
    });
    await review({
      actor: ACTOR,
      channel: { id: "channel-1", threadId: "thread-1", agentIds: ["agent-1"] },
    });
    expect(installs[0]?.ownerUserId).toBe(ACTOR.id);
  });
});

describe("the route", () => {
  function routes(
    over: {
      channel?: {
        id: string;
        threadId: string;
        agentIds: string[];
      } | null;
      report?: ManualReviewReport;
      review?: (input: ManualReviewInput) => Promise<ManualReviewReport>;
      rateLimit?: {
        maxPerHour?: number;
        windowMs?: number;
        now?: () => number;
      };
    } = {},
  ) {
    const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", {
        id: ACTOR.id,
        email: ACTOR.email,
        role: "user",
      });
      await next();
    };
    const asked: unknown[] = [];
    const app = createManualReviewRoutes(
      {
        store: {
          get: async () =>
            over.channel === undefined
              ? { id: "channel-1", threadId: "thread-1", agentIds: ["agent-1"] }
              : over.channel,
        } as never,
        review:
          over.review ??
          (async (input) => {
            asked.push(input);
            return (
              over.report ?? {
                state: "nothing",
                focus: null,
                proposals: [],
                note: "nothing",
                evidence: { messages: 2 },
              }
            );
          }),
        ...(over.rateLimit ? { rateLimit: over.rateLimit } : {}),
      },
      requireUser,
    );
    return { app, asked };
  }

  test("a review from the same origin answers its proposals", async () => {
    const { app, asked } = routes();
    const response = await app.request(
      "https://openbot.example.com/review-now",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://openbot.example.com",
        },
        body: JSON.stringify({ channelId: "channel-1", focus: "totals" }),
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      review: { state: "nothing" },
    });
    expect(asked[0]).toMatchObject({
      actor: { id: ACTOR.id },
      channel: { id: "channel-1", threadId: "thread-1" },
      focus: "totals",
    });
  });

  test("a /refine message carries its focus through the same route", async () => {
    const { app, asked } = routes();
    const response = await app.request(
      "https://openbot.example.com/review-now",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channelId: "channel-1",
          text: "/refine the totals row",
        }),
      },
    );
    expect(response.status).toBe(200);
    expect(asked[0]).toMatchObject({ focus: "the totals row" });
  });

  test("a text that is not the command is refused", async () => {
    const { app } = routes();
    const response = await app.request(
      "https://openbot.example.com/review-now",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channelId: "channel-1", text: "review it" }),
      },
    );
    expect(response.status).toBe(400);
  });

  test("another person's conversation is not found", async () => {
    const { app } = routes({ channel: null });
    const response = await app.request(
      "https://openbot.example.com/review-now",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channelId: "channel-2" }),
      },
    );
    expect(response.status).toBe(404);
  });

  test("learning off is a refusal the screen can explain", async () => {
    const { app } = routes({
      report: {
        state: "skipped",
        reason: "learning-off",
        focus: null,
        proposals: [],
        note: "Automatic learning is off.",
      },
    });
    const response = await app.request(
      "https://openbot.example.com/review-now",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channelId: "channel-1" }),
      },
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "Automatic learning is off.",
      reason: "learning-off",
    });
  });

  test("a cross-origin or non-JSON write is refused before anything is read", async () => {
    const { app } = routes();
    for (const headers of [
      { "content-type": "application/json", origin: "https://evil.example" },
      { "content-type": "text/plain" },
    ]) {
      const response = await app.request(
        "https://openbot.example.com/review-now",
        {
          method: "POST",
          headers,
          body: JSON.stringify({ channelId: "channel-1" }),
        },
      );
      expect(response.status).toBe(403);
    }
  });

  test("the 11th request in the same hour receives 429", async () => {
    const { app } = routes();
    for (let i = 0; i < 10; i++) {
      const res = await app.request("https://openbot.example.com/review-now", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channelId: "channel-1" }),
      });
      expect(res.status).toBe(200);
    }
    const eleventh = await app.request(
      "https://openbot.example.com/review-now",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "accept-language": "pt-BR",
        },
        body: JSON.stringify({ channelId: "channel-1" }),
      },
    );
    expect(eleventh.status).toBe(429);
    expect(eleventh.headers.get("retry-after")).toBeTruthy();
    const payload = (await eleventh.json()) as { error: string };
    expect(payload.error).toContain("limite");
  });

  test("a second review while one is still running receives 429, and the first is not lost", async () => {
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    let finish: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { app } = routes({
      review: async () => {
        started();
        await gate;
        return {
          state: "nothing",
          focus: null,
          proposals: [],
          note: "nothing",
          evidence: { messages: 2 },
        };
      },
    });

    const first = app.request("https://openbot.example.com/review-now", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channelId: "channel-1" }),
    });
    await running;
    const second = await app.request("https://openbot.example.com/review-now", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "accept-language": "pt-BR",
      },
      body: JSON.stringify({ channelId: "channel-1" }),
    });
    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBeTruthy();
    const payload = (await second.json()) as { error: string };
    expect(payload.error).toContain("andamento");

    finish();
    expect((await first).status).toBe(200);

    // The next request after the first finishes is allowed again: the in-flight slot was released.
    const third = await app.request("https://openbot.example.com/review-now", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channelId: "channel-1" }),
    });
    expect(third.status).toBe(200);
  });

  test("the review limit keeps its own counter, apart from the email limiter", async () => {
    const now = 1_000;
    const { app } = routes({ rateLimit: { now: () => now } });
    for (let i = 0; i < 10; i++) {
      const res = await app.request("https://openbot.example.com/review-now", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channelId: "channel-1" }),
      });
      expect(res.status).toBe(200);
    }

    // The mailer builds its own limiter (`server/src/email/index.ts`). Same person, same clock:
    // the ten reviews above must not have spent any of the mail allowance.
    const email = createEmailRateLimiter({ now: () => now });
    expect(email.check(ACTOR.id)).toEqual({ allowed: true });
    email.record(ACTOR.id);
    email.record(ACTOR.id);
    expect(email.check(ACTOR.id)).toEqual({ allowed: true });
    email.record(ACTOR.id);
    expect(email.check(ACTOR.id).allowed).toBe(false);
  });

  test("a refused proposal still answers 200 with the others, never 500", async () => {
    let revisions = 0;
    const review = createManualSkillReview({
      complete: async () =>
        JSON.stringify({
          changes: [
            {
              action: "update",
              slug: "monthly-close",
              title: "Monthly close",
              summary: "Updated close",
              instructions: "Updated instructions.",
              gist: "Changed during review",
            },
            {
              action: "create",
              slug: "fresh-skill",
              title: "Fresh skill",
              summary: "Brand new",
              instructions: "Step 1. Do it.",
              gist: "New skill",
            },
          ],
          note: "two proposals",
        }),
      learning: learning(),
      transcript: { getThreadMessages: async () => ({ messages: TRANSCRIPT }) },
      store: {
        listSkills: async () => [skill()],
        installSkill: async (input) => {
          if (input.slug === "monthly-close")
            throw new PluginRefusedError(
              "The skill changed since it was read.",
              null,
            );
        },
      },
      database: {} as never,
      recordRevision: async (input) => {
        revisions += 1;
        return {
          slug: input.next.slug,
          version: "v2",
          previousVersion: "v1",
          createdAt: new Date(),
        };
      },
    });
    const { app } = routes({ review });
    const response = await app.request(
      "https://openbot.example.com/review-now",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channelId: "channel-1" }),
      },
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      review: { proposals: { slug: string }[]; note: string };
    };
    expect(payload.review.proposals.map((proposal) => proposal.slug)).toEqual([
      "fresh-skill",
    ]);
    expect(payload.review.note).toContain("monthly-close");
    expect(revisions).toBe(0);
  });
});

describe("refusal handling and revision order (#781)", () => {
  test("a concurrent revision refusal skips that proposal, keeps the other, and writes no orphan skill_revisions row", async () => {
    const installs: Array<Record<string, unknown>> = [];
    const revisions: Array<Record<string, unknown>> = [];
    const review = createManualSkillReview({
      complete: async () =>
        JSON.stringify({
          changes: [
            {
              action: "update",
              slug: "monthly-close",
              title: "Monthly close",
              summary: "Updated close",
              instructions: "Updated instructions.",
              gist: "Changed during review",
            },
            {
              action: "create",
              slug: "fresh-skill",
              title: "Fresh skill",
              summary: "Brand new",
              instructions: "Step 1. Do it.",
              gist: "New skill",
            },
          ],
          note: "two proposals",
        }),
      learning: learning(),
      transcript: { getThreadMessages: async () => ({ messages: TRANSCRIPT }) },
      store: {
        listSkills: async () => [skill()],
        installSkill: async (input) => {
          if (input.slug === "monthly-close") {
            throw new PluginRefusedError(
              "The skill changed since it was read.",
              null,
            );
          }
          installs.push(input);
        },
      },
      database: {} as never,
      recordRevision: async (input) => {
        revisions.push(input as unknown as Record<string, unknown>);
        return {
          slug: input.next.slug,
          version: "v2",
          previousVersion: "v1",
          createdAt: new Date(),
        };
      },
    });

    const report = await review({
      actor: ACTOR,
      channel: { id: "channel-1", threadId: "thread-1", agentIds: ["agent-1"] },
    });

    expect(report.state).toBe("proposed");
    expect(report.proposals.map((p) => p.slug)).toEqual(["fresh-skill"]);
    expect(report.note).toContain("monthly-close");
    expect(revisions).toHaveLength(0);
    expect(installs[0]).toMatchObject({
      slug: "fresh-skill",
      expected: { kind: "new" },
    });
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "manual review against real plugin-store (#781)",
  () => {
    test("create proposal never overwrites another person's skill or a deployment skill with the same slug", async () => {
      const database = createDatabase(testDatabaseUrl(), TEST_POOL);
      const store = createPluginStore({
        brokerProvider: "composio",
        database,
        auditStore: createAuditStore(database),
        credentials: {
          readSecret: async () => null,
          create: async () => {
            throw new Error("unused");
          },
          updateSecret: async () => {
            throw new Error("unused");
          },
          revoke: async () => new Date(),
        },
        encryptionKey: "x".repeat(44),
        policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
      });

      const suffix = randomUUID().slice(0, 8);
      const askerId = `user_asker_${suffix}`;
      const otherId = `user_other_${suffix}`;
      const otherSlug = `other-skill-${suffix}`;
      const globalSlug = `global-skill-${suffix}`;
      const pendingSlug = `pending-skill-${suffix}`;

      await database
        .insert(users)
        .values([
          {
            id: askerId,
            email: `${askerId}@example.test`,
            name: "Asker",
            emailVerified: false,
          },
          {
            id: otherId,
            email: `${otherId}@example.test`,
            name: "Other",
            emailVerified: false,
          },
        ])
        .onConflictDoNothing();

      try {
        await store.installSkill({
          slug: otherSlug,
          title: "Other person's skill",
          summary: "Private summary",
          instructions: "Original other instructions.",
          ownerUserId: otherId,
          by: `${otherId}@example.test`,
        });
        await store.installSkill({
          slug: globalSlug,
          title: "Deployment skill",
          summary: "Global summary",
          instructions: "Original global instructions.",
          ownerUserId: null,
          by: "admin@example.test",
        });
        await store.installSkill({
          slug: pendingSlug,
          title: "Waiting proposal",
          summary: "Still waiting",
          instructions: "Original pending instructions.",
          ownerUserId: askerId,
          status: "pending",
          by: `${askerId}@example.test`,
        });

        const review = createManualSkillReview({
          complete: async () =>
            JSON.stringify({
              changes: [
                {
                  action: "create",
                  slug: otherSlug,
                  title: "Hijacked other",
                  summary: "Hijacked",
                  instructions: "Overwritten other!",
                  gist: "overwrite",
                },
                {
                  action: "create",
                  slug: globalSlug,
                  title: "Hijacked global",
                  summary: "Hijacked",
                  instructions: "Overwritten global!",
                  gist: "overwrite",
                },
                {
                  action: "create",
                  slug: pendingSlug,
                  title: "Hijacked pending",
                  summary: "Hijacked",
                  instructions: "Overwritten pending!",
                  gist: "overwrite",
                },
              ],
              note: "attempted creates",
            }),
          learning: learning(),
          transcript: {
            getThreadMessages: async () => ({ messages: TRANSCRIPT }),
          },
          store,
          database,
        });

        const report = await review({
          actor: { id: askerId, email: `${askerId}@example.test` },
          channel: {
            id: `ch-${suffix}`,
            threadId: `th-${suffix}`,
            agentIds: ["agent-1"],
          },
        });

        expect(report.state).toBe("nothing");
        expect(report.proposals).toEqual([]);
        expect(report.note).toContain("Discarded");
        expect(report.note).toContain(otherSlug);
        expect(report.note).toContain(globalSlug);
        expect(report.note).toContain(pendingSlug);

        const rows = await database
          .select({
            slug: skillsTable.slug,
            title: skillsTable.title,
            summary: skillsTable.summary,
            instructions: skillsTable.instructions,
            ownerUserId: skillsTable.ownerUserId,
            status: skillsTable.status,
          })
          .from(skillsTable)
          .where(
            inArray(skillsTable.slug, [otherSlug, globalSlug, pendingSlug]),
          );

        const otherRow = rows.find((r) => r.slug === otherSlug);
        const globalRow = rows.find((r) => r.slug === globalSlug);
        const pendingRow = rows.find((r) => r.slug === pendingSlug);
        expect(otherRow).toMatchObject({
          title: "Other person's skill",
          summary: "Private summary",
          instructions: "Original other instructions.",
          ownerUserId: otherId,
        });
        expect(globalRow).toMatchObject({
          title: "Deployment skill",
          summary: "Global summary",
          instructions: "Original global instructions.",
          ownerUserId: null,
        });
        expect(pendingRow).toMatchObject({
          title: "Waiting proposal",
          summary: "Still waiting",
          instructions: "Original pending instructions.",
          ownerUserId: askerId,
          status: "pending",
        });
      } finally {
        await database
          .delete(skillRevisions)
          .where(
            inArray(skillRevisions.slug, [otherSlug, globalSlug, pendingSlug]),
          );
        await database
          .delete(skillsTable)
          .where(
            inArray(skillsTable.slug, [otherSlug, globalSlug, pendingSlug]),
          );
        await database
          .delete(users)
          .where(inArray(users.id, [askerId, otherId]));
        await database.$client.close();
      }
    });

    test("a concurrent edit is skipped with no orphan revision row, and the other proposal enters", async () => {
      const database = createDatabase(testDatabaseUrl(), TEST_POOL);
      const store = createPluginStore({
        brokerProvider: "composio",
        database,
        auditStore: createAuditStore(database),
        credentials: {
          readSecret: async () => null,
          create: async () => {
            throw new Error("unused");
          },
          updateSecret: async () => {
            throw new Error("unused");
          },
          revoke: async () => new Date(),
        },
        encryptionKey: "x".repeat(44),
        policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
      });

      const suffix = randomUUID().slice(0, 8);
      const askerId = `user_asker_${suffix}`;
      const ownSlug = `own-skill-${suffix}`;
      const freshSlug = `fresh-skill-${suffix}`;

      await database
        .insert(users)
        .values({
          id: askerId,
          email: `${askerId}@example.test`,
          name: "Asker",
          emailVerified: false,
        })
        .onConflictDoNothing();

      try {
        await store.installSkill({
          slug: ownSlug,
          title: "Own skill",
          summary: "Mine",
          instructions: "Original instructions.",
          ownerUserId: askerId,
          by: `${askerId}@example.test`,
        });

        const review = createManualSkillReview({
          complete: async () =>
            JSON.stringify({
              changes: [
                {
                  action: "update",
                  slug: ownSlug,
                  title: "Own skill",
                  summary: "Mine",
                  instructions: "Edited in the review.",
                  gist: "edit",
                },
                {
                  action: "create",
                  slug: freshSlug,
                  title: "Fresh skill",
                  summary: "New",
                  instructions: "Step 1. Do it.",
                  gist: "new",
                },
              ],
              note: "two proposals",
            }),
          learning: learning(),
          transcript: {
            getThreadMessages: async () => ({ messages: TRANSCRIPT }),
          },
          store: {
            listSkills: async (actor) => {
              const listed = await store.listSkills(actor);
              // Another device saves the same skill between this read and the proposal write.
              await database
                .update(skillsTable)
                .set({
                  instructions: "Changed elsewhere.",
                  updatedAt: new Date(),
                })
                .where(eq(skillsTable.slug, ownSlug));
              return listed;
            },
            installSkill: (input) => store.installSkill(input),
          },
          database,
        });

        const report = await review({
          actor: { id: askerId, email: `${askerId}@example.test` },
          channel: {
            id: `ch-${suffix}`,
            threadId: `th-${suffix}`,
            agentIds: ["agent-1"],
          },
        });

        expect(report.state).toBe("proposed");
        expect(report.proposals.map((proposal) => proposal.slug)).toEqual([
          freshSlug,
        ]);
        expect(report.note).toContain(ownSlug);

        const revisions = await database
          .select({ slug: skillRevisions.slug })
          .from(skillRevisions)
          .where(inArray(skillRevisions.slug, [ownSlug, freshSlug]));
        expect(revisions).toHaveLength(0);

        const [own] = await database
          .select({ instructions: skillsTable.instructions })
          .from(skillsTable)
          .where(eq(skillsTable.slug, ownSlug));
        expect(own?.instructions).toBe("Changed elsewhere.");

        const [fresh] = await database
          .select({
            status: skillsTable.status,
            ownerUserId: skillsTable.ownerUserId,
            instructions: skillsTable.instructions,
          })
          .from(skillsTable)
          .where(eq(skillsTable.slug, freshSlug));
        expect(fresh).toMatchObject({
          status: "pending",
          ownerUserId: askerId,
          instructions: "Step 1. Do it.",
        });
      } finally {
        await database
          .delete(skillRevisions)
          .where(inArray(skillRevisions.slug, [ownSlug, freshSlug]));
        await database
          .delete(skillsTable)
          .where(inArray(skillsTable.slug, [ownSlug, freshSlug]));
        await database.delete(users).where(eq(users.id, askerId));
        await database.$client.close();
      }
    });
  },
);
