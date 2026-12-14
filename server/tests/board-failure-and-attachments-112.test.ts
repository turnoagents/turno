import { describe, expect, test } from "bun:test";
import {
  type BoardFailureReason,
  boardFailureMessage,
} from "@openbot/shared/board-stage2";
import {
  boardAttachmentHeaders,
  parseAttachmentIds,
  toBoardCommentAttachment,
  validateBoardAttachmentBytes,
} from "../src/board/attachments";
import { classifyTaskFailureReason } from "../src/tasks/state";
import { createTaskTurn } from "../src/tasks/turn";

describe("112 item 5 — task failure reasons and safe pt/en copy", () => {
  test("classifies all 5 failure reasons without leaking provider errors or internal paths", () => {
    expect(
      classifyTaskFailureReason(
        new Error(
          "Provider 403: /srv/openbot/keys/secret.json model gpt-5-pro is not available in your plan",
        ),
      ),
    ).toBe("model_outside_plan");

    expect(
      classifyTaskFailureReason(
        new Error("HTTP 429 insufficient_quota: billing limit exceeded"),
      ),
    ).toBe("quota_exceeded");

    expect(
      classifyTaskFailureReason(
        new Error("companion_offline: computer is offline at /Users/dev/app"),
      ),
    ).toBe("computer_offline");

    expect(
      classifyTaskFailureReason(
        new Error("Turn stopped after 180s (ETIMEDOUT)"),
      ),
    ).toBe("timeout");

    expect(
      classifyTaskFailureReason(
        new Error("Unexpected internal error at /var/lib/turno/worker.ts:42"),
      ),
    ).toBe("unknown");
  });

  test("every failure reason has safe pt-BR and en copy with no raw error tokens or paths", () => {
    const reasons: BoardFailureReason[] = [
      "model_outside_plan",
      "quota_exceeded",
      "computer_offline",
      "timeout",
      "unknown",
    ];
    for (const reason of reasons) {
      const msg = boardFailureMessage(reason);
      expect(msg["pt-BR"].length).toBeGreaterThan(10);
      expect(msg.en.length).toBeGreaterThan(10);
      expect(msg["pt-BR"]).not.toMatch(
        /\/Users\/|\/srv\/|\/var\/|stack|429|403/i,
      );
      expect(msg.en).not.toMatch(/\/Users\/|\/srv\/|\/var\/|stack|429|403/i);
    }
  });

  test("createTaskTurn invokes onTurnFailed on final failure with classified reason and forwards attachments on userMessage", async () => {
    const failedEvents: Array<{ reason: string; runId: string }> = [];
    const seenMessages: unknown[] = [];

    const turn = createTaskTurn({
      channels: {
        recordActivity: async () => {},
        signalBusy: async () => {},
      },
      actorFor: async (id) => ({ id }) as never,
      runTurn: async (input) => {
        seenMessages.push(input.userMessage);
        if (input.instruction === "fail-plan") {
          throw new Error("The selected model is not included in your plan");
        }
        return { replyText: "ok" } as never;
      },
      onTurnFailed: ({ reason, runId }) => {
        failedEvents.push({ reason, runId });
      },
    });

    const scope = {
      ownerUserId: "u1",
      channelId: "ch1",
      agentId: "ag1",
      threadId: "th1",
    };

    // Non-final attempt does not fire onTurnFailed
    await expect(
      turn(scope, {
        runId: "run-1",
        askId: "ask-1",
        text: "fail-plan",
        signal: new AbortController().signal,
        final: false,
      }),
    ).rejects.toThrow();
    expect(failedEvents).toHaveLength(0);

    // Final attempt fires onTurnFailed with classified reason
    await expect(
      turn(scope, {
        runId: "run-2",
        askId: "ask-1",
        text: "fail-plan",
        signal: new AbortController().signal,
        final: true,
      }),
    ).rejects.toThrow();
    expect(failedEvents).toEqual([
      { reason: "model_outside_plan", runId: "run-2" },
    ]);

    // Attachments on a comment/change-request turn are forwarded as AG-UI parts
    await turn(scope, {
      runId: "run-3",
      askId: "ask-3",
      text: "Use this spec",
      attachments: [
        { id: "att-1", name: "spec.pdf", mimeType: "application/pdf" },
        { id: "att-2", name: "mock.png", mimeType: "image/png" },
      ],
      signal: new AbortController().signal,
      final: true,
    });
    expect(seenMessages.at(-1)).toEqual({
      id: "ask-3",
      role: "user",
      content: [
        { type: "text", text: "Use this spec" },
        {
          type: "document",
          source: {
            type: "url",
            value: "/api/attachments/att-1",
            mimeType: "application/pdf",
          },
          metadata: { attachmentId: "att-1", filename: "spec.pdf" },
        },
        {
          type: "image",
          source: {
            type: "url",
            value: "/api/attachments/att-2",
            mimeType: "image/png",
          },
          metadata: { attachmentId: "att-2", filename: "mock.png" },
        },
      ],
    });
  });
});

describe("112 item 6 — board comment attachment validation, headers and limits", () => {
  test("accepts allowed text/image files and rejects SVG and oversized files with conversation limits", () => {
    const ok = validateBoardAttachmentBytes({
      name: "notes.txt",
      declaredType: "text/plain",
      bytes: new TextEncoder().encode("hello board"),
      objectStore: false,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.mimeType).toBe("text/plain");
      expect(ok.sizeBytes).toBe(11);
    }

    const svg = validateBoardAttachmentBytes({
      name: "icon.svg",
      declaredType: "image/svg+xml",
      bytes: new TextEncoder().encode(
        "<svg xmlns='http://www.w3.org/2000/svg'/>",
      ),
      objectStore: false,
    });
    expect(svg.ok).toBe(false);
    if (!svg.ok) expect(svg.status).toBe(415);

    const hugeText = validateBoardAttachmentBytes({
      name: "huge.txt",
      declaredType: "text/plain",
      bytes: new Uint8Array(11 * 1024 * 1024),
      objectStore: false,
    });
    expect(hugeText.ok).toBe(false);
    if (!hugeText.ok) expect(hugeText.status).toBe(413);
  });

  test("builds board-scoped URLs, safe download headers, and enforces max 8 attachmentIds", () => {
    const att = toBoardCommentAttachment({
      id: "11111111-1111-4111-8111-111111111111",
      itemId: "item-42",
      name: "report.pdf",
      mimeType: "application/pdf",
      kind: "pdf",
      sizeBytes: 2048,
    });
    expect(att.downloadUrl).toBe(
      "/api/board/items/item-42/attachments/11111111-1111-4111-8111-111111111111",
    );

    const pdfHeaders = boardAttachmentHeaders({
      name: "report.pdf",
      mimeType: "application/pdf",
    });
    expect(pdfHeaders["X-Content-Type-Options"]).toBe("nosniff");
    expect(pdfHeaders["Content-Disposition"]).toContain("attachment;");
    expect(pdfHeaders["Cache-Control"]).toBe("private, no-cache");

    const imgHeaders = boardAttachmentHeaders({
      name: "photo.png",
      mimeType: "image/png",
    });
    expect(imgHeaders["Content-Disposition"]).toBe("inline");

    expect(() => parseAttachmentIds(["not-a-uuid"])).toThrow();
    const nine = Array.from(
      { length: 9 },
      (_, idx) => `11111111-1111-4111-8111-11111111111${idx}`,
    );
    expect(() => parseAttachmentIds(nine)).toThrow();
  });
});
