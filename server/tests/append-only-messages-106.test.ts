import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  computeThreadMessageDelta,
  hashMessagePayload,
  isInternalMessageId,
  normalizeThreadMessages,
  type StoredThreadMessageRow,
} from "../src/persistence/thread-messages";

const sliceAppendOnlyPage = (
  rows: readonly StoredThreadMessageRow[],
  limit: number,
  cursor?: string,
) => {
  const visible = [...rows]
    .filter((row) => !isInternalMessageId(row.messageId))
    .sort((a, b) => a.ordinal - b.ordinal);
  let endIndex = visible.length;
  if (cursor !== undefined) {
    const cursorIdx = visible.findIndex((row) => row.messageId === cursor);
    if (cursorIdx === -1) {
      return { messages: [], nextCursor: null, cursorFound: false };
    }
    endIndex = cursorIdx;
  }
  const startIndex = Math.max(0, endIndex - limit);
  const pageRows = visible.slice(startIndex, endIndex);
  return {
    messages: pageRows.map((row) => row.payload ?? {}),
    nextCursor: startIndex > 0 ? (pageRows[0]?.messageId ?? null) : null,
    cursorFound: true,
  };
};

interface InMemoryMessageStore {
  rows: Map<string, StoredThreadMessageRow>;
  totalBytesWritten: number;
  totalRowsInserted: number;
  totalRowsUpdated: number;
}

const createStore = (): InMemoryMessageStore => ({
  rows: new Map(),
  totalBytesWritten: 0,
  totalRowsInserted: 0,
  totalRowsUpdated: 0,
});

const applyTurn = (
  store: InMemoryMessageStore,
  runId: string,
  messages: readonly Record<string, unknown>[],
  options: { allowRemoval: boolean },
) => {
  const normalized = normalizeThreadMessages(messages, "2026-12-11T12:00:00Z");
  const current = [...store.rows.values()].sort(
    (a, b) => a.ordinal - b.ordinal,
  );
  const delta = computeThreadMessageDelta(current, normalized, options);

  for (const id of delta.remove) {
    store.rows.delete(id);
  }
  for (const upd of delta.update) {
    const prev = store.rows.get(upd.messageId);
    if (!prev) continue;
    store.rows.set(upd.messageId, {
      ...prev,
      ordinal: upd.ordinal,
      role: upd.role,
      payload: upd.payload,
      payloadHash: upd.payloadHash,
    });
    store.totalRowsUpdated += 1;
    store.totalBytesWritten += JSON.stringify(upd.payload).length;
  }
  for (const ins of delta.insert) {
    store.rows.set(ins.messageId, {
      messageId: ins.messageId,
      ordinal: ins.ordinal,
      runId,
      role: ins.role,
      payload: ins.payload,
      payloadHash: ins.payloadHash,
      createdAt: ins.createdAt,
    });
    store.totalRowsInserted += 1;
    store.totalBytesWritten += JSON.stringify(ins.payload).length;
  }
  return delta;
};

const readOrderedPayloads = (store: InMemoryMessageStore) =>
  [...store.rows.values()]
    .sort((a, b) => a.ordinal - b.ordinal)
    .map((row) => row.payload);

type ConversationOp =
  | {
      kind: "append";
      role: "user" | "assistant" | "tool";
      content: string;
      internal: boolean;
    }
  | { kind: "edit"; indexSeed: number; content: string }
  | { kind: "delete"; indexSeed: number }
  | { kind: "partial_running"; content: string };

const opArbitrary: fc.Arbitrary<ConversationOp> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant("append" as const),
      role: fc.constantFrom(
        "user" as const,
        "assistant" as const,
        "tool" as const,
      ),
      content: fc.string({ minLength: 1, maxLength: 60 }),
      internal: fc.boolean().map((b) => b && Math.random() < 0.2),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("edit" as const),
      indexSeed: fc.nat(100),
      content: fc.string({ minLength: 1, maxLength: 60 }),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("delete" as const),
      indexSeed: fc.nat(100),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("partial_running" as const),
      content: fc.string({ minLength: 1, maxLength: 40 }),
    }),
  },
);

describe("append-only thread messages (#249)", () => {
  test("property: order and content match full snapshots across arbitrary appends, edits, deletions, and partial runs", () => {
    fc.assert(
      fc.property(
        fc.array(opArbitrary, { minLength: 1, maxLength: 40 }),
        (ops) => {
          const store = createStore();
          let snapshot: Record<string, unknown>[] = [];
          let nextId = 1;
          let runSeq = 1;

          for (const op of ops) {
            if (op.kind === "append") {
              const id = op.internal
                ? `internal:note-${nextId++}`
                : `msg-${nextId++}`;
              snapshot = [
                ...snapshot,
                { id, role: op.role, content: op.content },
              ];
              applyTurn(store, `run-${runSeq++}`, snapshot, {
                allowRemoval: true,
              });
            } else if (op.kind === "edit" && snapshot.length > 0) {
              const idx = op.indexSeed % snapshot.length;
              snapshot = snapshot.map((msg, i) =>
                i === idx ? { ...msg, content: op.content } : msg,
              );
              applyTurn(store, `run-${runSeq++}`, snapshot, {
                allowRemoval: true,
              });
            } else if (op.kind === "delete" && snapshot.length > 0) {
              const idx = op.indexSeed % snapshot.length;
              snapshot = snapshot.filter((_, i) => i !== idx);
              applyTurn(store, `run-${runSeq++}`, snapshot, {
                allowRemoval: true,
              });
            } else if (op.kind === "partial_running") {
              // Simulate a running turn that only carries the last 3 messages plus one new draft.
              const draftId = `msg-${nextId++}`;
              const tail = snapshot.slice(-3);
              const draft = {
                id: draftId,
                role: "assistant",
                content: op.content,
              };
              const partialWindow = [...tail, draft];
              applyTurn(store, `run-${runSeq++}`, partialWindow, {
                allowRemoval: false,
              });
              // The draft was appended without deleting earlier messages from snapshot.
              snapshot = [...snapshot, draft];
            }

            expect(readOrderedPayloads(store)).toEqual(snapshot);
            expect(store.rows.size).toBe(snapshot.length);
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  test("property: cumulative write volume grows linearly O(N) instead of quadratic O(N^2)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 15, max: 60 }),
        fc.string({ minLength: 20, maxLength: 80 }),
        (turnCount, payloadText) => {
          const store = createStore();
          const snapshot: Record<string, unknown>[] = [];
          let quadraticSnapshotBytes = 0;

          for (let i = 0; i < turnCount; i++) {
            snapshot.push({
              id: `m-${i}`,
              role: i % 2 === 0 ? "user" : "assistant",
              content: `${payloadText}-${i}`,
            });
            quadraticSnapshotBytes += JSON.stringify(snapshot).length;
            applyTurn(store, `run-${i}`, snapshot, { allowRemoval: true });
          }

          const finalSnapshotBytes = JSON.stringify(snapshot).length;
          // Each message was written exactly once: zero redundant rewrites.
          expect(store.totalRowsInserted).toBe(turnCount);
          expect(store.totalRowsUpdated).toBe(0);
          expect(store.rows.size).toBe(turnCount);
          // Total bytes written stays bounded by ~1x the final conversation size, far below O(N^2).
          expect(store.totalBytesWritten).toBeLessThanOrEqual(
            finalSnapshotBytes,
          );
          expect(store.totalBytesWritten * 5).toBeLessThan(
            quadraticSnapshotBytes,
          );
        },
      ),
      { numRuns: 30 },
    );
  });

  test("2,000-message conversation paginates first page well under 300ms and walks cleanly to start", () => {
    const rows: StoredThreadMessageRow[] = [];
    let ordinal = 0;
    for (let i = 0; i < 2000; i++) {
      if (i % 100 === 0) {
        const internalPayload = {
          id: `internal:handoff-${i}`,
          role: "user",
          content: "Internal handoff prompt",
        };
        rows.push({
          messageId: internalPayload.id,
          ordinal: ordinal++,
          runId: `run-${Math.floor(i / 2)}`,
          role: "user",
          payload: internalPayload,
          payloadHash: hashMessagePayload(internalPayload),
        });
      }
      const payload = {
        id: `msg-${i}`,
        role: i % 2 === 0 ? "user" : "assistant",
        content: `Turn message number ${i} with sample conversation content.`,
      };
      rows.push({
        messageId: payload.id,
        ordinal: ordinal++,
        runId: `run-${Math.floor(i / 2)}`,
        role: payload.role,
        payload,
        payloadHash: hashMessagePayload(payload),
      });
    }

    const start = performance.now();
    const firstPage = sliceAppendOnlyPage(rows, 50);
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(300);
    expect(firstPage.cursorFound).toBe(true);
    expect(firstPage.messages).toHaveLength(50);
    expect(firstPage.messages[0]?.id).toBe("msg-1950");
    expect(firstPage.messages[49]?.id).toBe("msg-1999");
    expect(firstPage.nextCursor).toBe("msg-1950");

    // Walk all pages back to message 0 and verify no duplicates or internal messages leak.
    const collected: Record<string, unknown>[] = [];
    let cursor: string | undefined;
    let pages = 0;
    while (true) {
      const page = sliceAppendOnlyPage(rows, 50, cursor);
      expect(page.cursorFound).toBe(true);
      collected.unshift(...page.messages);
      pages += 1;
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }

    expect(pages).toBe(40);
    expect(collected).toHaveLength(2000);
    expect(collected[0]?.id).toBe("msg-0");
    expect(collected[1999]?.id).toBe("msg-1999");
    expect(collected.some((m) => isInternalMessageId(String(m.id ?? "")))).toBe(
      false,
    );

    const missing = sliceAppendOnlyPage(rows, 50, "non-existent-cursor");
    expect(missing.cursorFound).toBe(false);
  });

  test("idempotent backfill produces zero duplicates when executed twice", () => {
    const legacySnapshot = Array.from({ length: 12 }, (_, i) => ({
      id: `legacy-${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Legacy turn ${i}`,
    }));
    const store = createStore();

    const first = applyTurn(store, "legacy-run", legacySnapshot, {
      allowRemoval: false,
    });
    expect(first.insert).toHaveLength(12);
    expect(first.update).toHaveLength(0);

    const second = applyTurn(store, "legacy-run", legacySnapshot, {
      allowRemoval: false,
    });
    expect(second.insert).toHaveLength(0);
    expect(second.update).toHaveLength(0);
    expect(store.rows.size).toBe(12);
    expect(readOrderedPayloads(store)).toEqual(legacySnapshot);
  });
});
