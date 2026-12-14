import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { currentRunOrigin } from "../src/agents/run-origin";
import { createPersonResponseTick } from "../src/approvals/person-response-sweep";
import {
  createApprovalQuestions,
  personQuestionSchema,
} from "../src/approvals/questions";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema";
import { workItems } from "../src/db/schema/work";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

/**
 * Sentinel attack — task 105 (#806), finding 3.
 *
 * `ask_person` is on the customer allowlist. The question is stored as a `person.question` work
 * item whose schema keeps the person, the Bot, the conversation, the run and the initiator — but
 * not the run origin. When the owner answers it in the inbox, `person-response-sweep` resumes the
 * conversation through the ordinary headless runner with no `withRunOrigin`, so the external run
 * comes back as the owner, holding every tool the closed list was meant to hide.
 *
 * The test asserts the resumed turn still sees `external`. It fails while the origin is lost.
 */

const configured = process.env.TEST_DATABASE_URL?.trim();
const databaseUrl = configured ? testDatabaseUrlFrom(process.env) : undefined;
const db = databaseUrl ? describe : describe.skip;

db("SENTINEL 105 — a customer's question resumes with its run origin", () => {
  test("P1: the answer to ask_person keeps the external origin (expected: external)", async () => {
    const database = createDatabase(databaseUrl as string, TEST_POOL);
    const suite = randomUUID().slice(0, 8);
    const owner = `s105-question-owner-${suite}`;
    const bot = `s105-question-bot-${suite}`;
    const threadId = `s105-question-thread-${suite}`;
    const channelId = `s105-question-channel-${suite}`;
    const questionId = `s105-question-${suite}`;
    try {
      await database.insert(users).values({
        id: owner,
        email: `${owner}@example.test`,
        name: "S105 Question Person",
      });

      /*
       * The row `coordination-wiring.ts` writes when an external run calls ask_person. It is
       * built from the escalation tool's fields; `runOrigin` is not one of them, and the schema
       * below is what later reads it back.
       */
      const payload = {
        actorId: owner,
        botId: bot,
        threadId,
        runId: `s105-run-${suite}`,
        question: "Qual é o número do pedido?",
        why: "Preciso confirmar antes de responder.",
        mode: "completed_question" as const,
        sourceBotId: bot,
        channelId,
        initiator: { kind: "person" as const },
        toolName: "ask_person",
        args: { question: "Qual é o número do pedido?" },
        // Written by coordination-wiring from the live external run since #806 t111.
        runOrigin: "external" as const,
        runOriginChannel: "WhatsApp",
      };
      await database.insert(workItems).values({
        kind: "person.question",
        key: questionId,
        payload,
      });

      const parsed = personQuestionSchema.parse(payload);
      // The schema keeps the origin now (#806 t111).
      expect(parsed.runOrigin).toBe("external");

      const questions = createApprovalQuestions(
        database,
        async () => undefined,
      );
      await questions.respond(owner, questionId, "Pedido 123", {
        inConversation: false,
      });

      let observed: ReturnType<typeof currentRunOrigin> | undefined;
      const tick = createPersonResponseTick({
        approvalQueue: createWorkQueue(database),
        personResponseOwner: `s105-person-response-${suite}`,
        authoriseQuestion: async () => undefined,
        approvalContinuationRunner: (async () => {
          observed = currentRunOrigin();
          return { replyText: "ok" };
        }) as never,
        responsibilityStore: {} as never,
        responsibilityAnswerTurn: (() => {
          throw new Error("not a responsibility question");
        }) as never,
        sourceForCoordinationRun: async () => null,
        channelStore: {} as never,
        actorFor: async (id) => ({ id, role: "admin" }) as never,
        notify: async () => undefined,
      });
      await tick();

      expect(
        observed,
        "the answer resumed the customer's conversation as the owner, with the owner's tools",
      ).toEqual({ origin: "external", channel: "WhatsApp" });
    } finally {
      await database
        .delete(workItems)
        .where(eq(workItems.kind, "person.question"));
      await database
        .delete(workItems)
        .where(eq(workItems.kind, "person.response"));
      await database.delete(users).where(eq(users.id, owner));
      await database.$client.close();
    }
  });
});
