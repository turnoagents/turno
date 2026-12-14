import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema/core";
import {
  proactiveBotLearning,
  proactiveSettings,
  proactiveSuggestions,
} from "../src/db/schema/proactive";
import { createProactiveStore } from "../src/proactive/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const hasDatabase = Boolean(process.env.TEST_DATABASE_URL);

describe.skipIf(!hasDatabase)(
  "#793 proactive learning & 14-day pause (Postgres)",
  () => {
    const database = createDatabase(testDatabaseUrl(), TEST_POOL);
    const store = createProactiveStore(database);
    const prefix = `t39-${randomUUID()}`;
    const alice = `${prefix}-alice`;
    const bob = `${prefix}-bob`;
    const botId = `${prefix}-bot`;
    const settingId = `${prefix}-setting`;

    beforeAll(async () => {
      await database.insert(users).values([
        { id: alice, email: `${alice}@example.test`, name: "Alice" },
        { id: bob, email: `${bob}@example.test`, name: "Bob" },
      ]);
      await database.insert(agents).values({
        id: botId,
        name: "Chefia",
        type: "built_in",
        configuration: {},
      });
      await database.insert(proactiveSettings).values({
        id: settingId,
        ownerUserId: alice,
        agentId: botId,
        channelId: `${prefix}-chan`,
        threadId: `${prefix}-thread`,
      });
    });

    afterAll(async () => {
      await database
        .delete(proactiveBotLearning)
        .where(inArray(proactiveBotLearning.ownerUserId, [alice, bob]));
      await database
        .delete(proactiveSuggestions)
        .where(eq(proactiveSuggestions.settingId, settingId));
      await database
        .delete(proactiveSettings)
        .where(eq(proactiveSettings.id, settingId));
      await database.delete(agents).where(eq(agents.id, botId));
      await database.delete(users).where(inArray(users.id, [alice, bob]));
      await database.$client.close();
    });

    test("Useful keeps item, Not useful hides with optional reason/note, updates learned note, and isolates per user", async () => {
      const s1 = await store.addSuggestion({
        ownerUserId: alice,
        agentId: botId,
        settingId,
        runId: `${prefix}-r1`,
        title: "Approve vendor contract",
        detail: "Waiting since yesterday",
        sourceApp: "Gmail",
        sourceRef: "gmail/read",
        sourceLink: null,
      });
      const s2 = await store.addSuggestion({
        ownerUserId: alice,
        agentId: botId,
        settingId,
        runId: `${prefix}-r1`,
        title: "Weekly digest newsletter",
        detail: "Digest arrived",
        sourceApp: "Gmail",
        sourceRef: "gmail/read",
        sourceLink: null,
      });

      const useful = await store.recordFeedback(alice, s1.id, {
        feedback: "useful",
      });
      expect(useful.status).toBe("open");
      expect(useful.feedback).toBe("useful");

      const notUseful = await store.recordFeedback(alice, s2.id, {
        feedback: "not_useful",
        reason: "too_small",
        note: "Don't alert me about newsletters",
      });
      expect(notUseful.status).toBe("dismissed");
      expect(notUseful.feedbackReason).toBe("too_small");
      expect(notUseful.feedbackNote).toBe("Don't alert me about newsletters");

      const aliceLearning = await store.getLearning(alice, botId);
      expect(aliceLearning.note).toContain("Approve vendor contract");
      expect(aliceLearning.note).toContain("Weekly digest newsletter");

      // Another person (Bob) cannot read Alice's learned note and has his own empty row.
      const bobLearning = await store.getLearning(bob, botId);
      expect(bobLearning.note).toBe("");

      // Alice can edit her note; Bob still sees empty.
      await store.updateLearnedNote(alice, botId, {
        note: "Only alert me on contracts and invoices.",
      });
      expect((await store.getLearning(alice, botId)).note).toBe(
        "Only alert me on contracts and invoices.",
      );
      expect((await store.getLearning(bob, botId)).note).toBe("");
    });

    test("14 days without reaction pauses with one notification only, and resume resets clock", async () => {
      const day0 = new Date("2026-11-01T10:00:00Z");
      const day15 = new Date("2026-11-16T10:00:00Z");

      await database
        .delete(proactiveBotLearning)
        .where(eq(proactiveBotLearning.ownerUserId, alice));
      await database
        .delete(proactiveSuggestions)
        .where(eq(proactiveSuggestions.settingId, settingId));

      await database.insert(proactiveSuggestions).values({
        id: randomUUID(),
        ownerUserId: alice,
        agentId: botId,
        settingId,
        runId: `${prefix}-r-old`,
        title: "Old unanswered item",
        detail: "Nobody reacted",
        status: "open",
        createdAt: day0,
      });

      const first = await store.evaluateInactivityPause(alice, botId, day15);
      expect(first).toEqual({ paused: true, shouldNotify: true });

      // Second check stays paused and does NOT notify again.
      const second = await store.evaluateInactivityPause(alice, botId, day15);
      expect(second).toEqual({ paused: true, shouldNotify: false });

      // Resume resets the clock so immediately checking is no longer paused.
      await store.resumeFromInactivity(alice, botId, day15);
      const afterResume = await store.evaluateInactivityPause(
        alice,
        botId,
        day15,
      );
      expect(afterResume).toEqual({ paused: false, shouldNotify: false });
    });

    test("a reaction keeps check-ins on, and lifts a pause that already happened", async () => {
      const day0 = new Date("2026-11-01T10:00:00Z");
      const day13 = new Date("2026-11-14T10:00:00Z");
      const day15 = new Date("2026-11-16T10:00:00Z");

      await database
        .delete(proactiveBotLearning)
        .where(eq(proactiveBotLearning.ownerUserId, alice));
      await database
        .delete(proactiveSuggestions)
        .where(eq(proactiveSuggestions.settingId, settingId));

      const raisable = await database
        .insert(proactiveSuggestions)
        .values({
          id: randomUUID(),
          ownerUserId: alice,
          agentId: botId,
          settingId,
          runId: `${prefix}-r-reaction`,
          title: "Reply to the auditor",
          detail: "Waiting since yesterday",
          status: "open",
          createdAt: day0,
        })
        .returning();

      // A reaction on day 13, two days before the 14-day mark, resets the clock.
      await store.recordFeedback(
        alice,
        raisable[0]!.id,
        { feedback: "useful" },
        day13,
      );
      expect(await store.evaluateInactivityPause(alice, botId, day15)).toEqual({
        paused: false,
        shouldNotify: false,
      });

      // An old item with no reaction does pause; a later reaction lifts the pause.
      await database
        .delete(proactiveSuggestions)
        .where(eq(proactiveSuggestions.settingId, settingId));
      const old = await database
        .insert(proactiveSuggestions)
        .values({
          id: randomUUID(),
          ownerUserId: alice,
          agentId: botId,
          settingId,
          runId: `${prefix}-r-old-2`,
          title: "Old item nobody answered",
          detail: "Nobody reacted",
          status: "open",
          createdAt: day0,
        })
        .returning();
      await database
        .update(proactiveBotLearning)
        .set({ lastReactionAt: null, resumedAt: null })
        .where(eq(proactiveBotLearning.ownerUserId, alice));
      expect(await store.evaluateInactivityPause(alice, botId, day15)).toEqual({
        paused: true,
        shouldNotify: true,
      });

      await store.recordFeedback(
        alice,
        old[0]!.id,
        { feedback: "not_useful" },
        day15,
      );
      expect(await store.evaluateInactivityPause(alice, botId, day15)).toEqual({
        paused: false,
        shouldNotify: false,
      });
    });
  },
);
