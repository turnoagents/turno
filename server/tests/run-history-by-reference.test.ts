// Ported from CopilotKit/OpenBot PR #3080 (9fde09ca0) (MIT). See THIRD_PARTY_NOTICES.md.
import { describe, expect, test } from "bun:test";
import { MessageSchema } from "@ag-ui/core/schemas";
import {
  byReference,
  fillRunParts,
  HISTORY_ANCHOR_MAX,
  RUN_PARTS,
} from "@openbot/shared/run-parts";
import { readableStoredTurns } from "@openbot/shared/stored-turns";
import { fitHistoryForModel } from "../src/conversation/context-fit";
import {
  createRunPartsStore,
  resolveRunPartsRequest,
  runPartsScopeFor,
} from "../src/run-parts-store";

/**
 * A LONG CONVERSATION'S TURN CARRIES ONLY WHAT THE SCREEN HOLDS, AND THE MODEL GETS ALL OF IT.
 *
 * The screen opens a 200-message thread at its newest 50 messages (its page size), and sends a run
 * that names the first of them. The server puts the 150 stored messages before it back, as the
 * browser would have read them, and the model is handed the whole 200 (plus the new message),
 * cut only by the model's window. This is the server's half of CopilotKit/OpenBot #3080: the app's
 * half is `app/tests/run-parts-history.test.tsx`.
 */

const STORED_COUNT = 200;
const PAGE = 50;

/** The store's own dialect, tools included: `{id, name, args}` is how the runtime writes a call. */
function storedThread() {
  return Array.from({ length: STORED_COUNT }, (_, index) =>
    index % 7 === 3
      ? {
          id: `m${index}`,
          role: "assistant",
          content: null,
          toolCalls: [
            { id: `call-${index}`, name: "search_notes", args: { n: index } },
          ],
        }
      : index % 7 === 4
        ? {
            id: `m${index}`,
            role: "tool",
            content: "Found it.",
            toolCallId: `call-${index - 1}`,
          }
        : index % 2 === 0
          ? { id: `m${index}`, role: "user", content: `Question ${index}` }
          : { id: `m${index}`, role: "assistant", content: `Answer ${index}` },
  );
}

/** What the server reads for a run: the stored messages before the run's first message. */
function historyReader(stored: readonly unknown[]) {
  return async (threadId: string, before: string) => {
    if (threadId !== "thread-long") return undefined;
    const at = stored.findIndex(
      (message) => (message as { id?: string }).id === before,
    );
    if (at < 0) return undefined;
    return readableStoredTurns(
      stored.slice(0, at),
      (candidate) => MessageSchema.safeParse(candidate).success,
    ).messages;
  };
}

/** A run the screen sends: its newest page plus the message the person just typed. */
function screenRun() {
  const stored = storedThread();
  return {
    threadId: "thread-long",
    runId: "run-long",
    state: {},
    tools: [],
    context: [],
    messages: [
      ...stored.slice(STORED_COUNT - PAGE),
      { id: "m-new", role: "user", content: "And the next one?" },
    ],
    forwardedProps: {},
  };
}

function conversationIds(body: Record<string, unknown>): string[] {
  return (body.messages as { id: string; role: string }[]).map(
    (message) => message.id,
  );
}

describe("run history by reference (#784)", () => {
  test("a 200-message conversation: the run carries 50, the server restores 200, and the model gets all of them", async () => {
    const stored = storedThread();
    const run = screenRun();
    const first = (run.messages[0] as { id: string }).id;
    expect(first).toBe(`m${STORED_COUNT - PAGE}`);

    const wire = await byReference(
      run as unknown as Record<string, unknown>,
      () => false,
      { historyBefore: first },
    );
    const references = (wire.body.context as Record<string, unknown>)[
      RUN_PARTS
    ] as {
      history?: { before: string };
    };
    expect(references.history).toEqual({ before: first });
    // The wire carries the page and the new message, not the 200.
    expect((wire.body.messages as unknown[]).length).toBe(PAGE + 1);

    const filled = await fillRunParts(wire.body, async () => undefined, {
      history: historyReader(stored),
    });
    expect(filled.outcome).toBe("filled");
    if (filled.outcome !== "filled") return;
    const ids = conversationIds(filled.body);
    expect(ids).toHaveLength(STORED_COUNT + 1);
    expect(ids.slice(0, STORED_COUNT)).toEqual(
      stored.map((message) => message.id),
    );
    expect(ids.at(-1)).toBe("m-new");

    // The model's window is the only cutter: with room, every message arrives.
    const fit = fitHistoryForModel({
      messages: filled.body.messages as never,
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      contextWindow: 200_000,
      reservedTokens: 4_000,
    });
    expect(fit.compacted).toBe(false);
    expect(fit.messages).toHaveLength(STORED_COUNT + 1);
    expect(conversationIds({ messages: fit.messages })).toEqual(ids);
  });

  test("through the server's request path, with the run-parts store", async () => {
    const stored = storedThread();
    const run = screenRun();
    const first = (run.messages[0] as { id: string }).id;
    const wire = await byReference(
      run as unknown as Record<string, unknown>,
      () => false,
      { historyBefore: first },
    );
    const request = new Request("http://localhost/api/runtime/agent/bot/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(wire.body),
    });
    const resolved = await resolveRunPartsRequest(
      request,
      { method: "agent/run" },
      runPartsScopeFor("person"),
      createRunPartsStore(),
      historyReader(stored),
    );
    expect(resolved.kind).toBe("filled");
    if (resolved.kind !== "filled") return;
    const body = (await resolved.request.json()) as Record<string, unknown>;
    expect(conversationIds(body)).toHaveLength(STORED_COUNT + 1);
  });

  test("a store that lost the run's first message refuses it, so the app sends the run whole", async () => {
    const run = screenRun();
    const first = (run.messages[0] as { id: string }).id;
    const wire = await byReference(
      run as unknown as Record<string, unknown>,
      () => false,
      { historyBefore: first },
    );
    const filled = await fillRunParts(wire.body, async () => undefined, {
      history: async () => undefined,
    });
    expect(filled).toEqual({ outcome: "needed", parts: ["history"] });
  });

  test("a history anchor is a message id, bounded", async () => {
    const run = screenRun();
    const wire = await byReference(
      run as unknown as Record<string, unknown>,
      () => false,
      { historyBefore: "x".repeat(HISTORY_ANCHOR_MAX + 1) },
    );
    const filled = await fillRunParts(wire.body, async () => undefined, {
      history: async () => [],
    });
    // A malformed reference is not read as the form at all: it goes as sent, and the runtime
    // refuses it rather than running a page as though it were the whole conversation.
    expect(filled).toEqual({ outcome: "as-sent" });
  });

  test("without a reader, a run that names its history goes as sent, which the runtime refuses", async () => {
    const run = screenRun();
    const first = (run.messages[0] as { id: string }).id;
    const wire = await byReference(
      run as unknown as Record<string, unknown>,
      () => false,
      { historyBefore: first },
    );
    const filled = await fillRunParts(wire.body, async () => undefined);
    // Not read as the form: a page must never run as though it were the whole conversation.
    expect(filled).toEqual({ outcome: "as-sent" });
  });
});
