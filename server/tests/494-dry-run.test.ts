import { expect, test } from "bun:test";
import { MAX_SHARED_FILE_BYTES } from "@openbot/shared/delivered-file";
import type { AuditEventInput } from "../src/audit";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";

/*
 * #494 repro (Sentinel): a dry-run deny must be on the trail with its rule, as `govern` does for
 * every other action. Today `shareFile` builds its own decision after the loop, so a dry-run match
 * is lost and the row says "allowed, default".
 */
test("dry-run deny on download_file is recorded for share_file", async () => {
  const audit: AuditEventInput[] = [];
  const gateway = createComputerGateway({
    provider: {
      name: "test",
      isolation: "per-person",
      locate: async () => "http://computer:4100",
      status: async (seat) => ({ botId: seat.botId, state: "ready" }),
      list: async () => [],
      stop: async () => ({ wasRunning: true }),
      reset: async () => ({ cleared: true }),
    },
    auditStore: {
      insert: async (event) => {
        audit.push(event);
      },
    },
    policy: () => ({
      mode: "dry-run",
      allow: ["true"],
      deny: ['intent == "download_file"'],
    }),
    fetchImpl: (async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { "content-length": "3" },
      })) as unknown as typeof fetch,
  });
  const result = await gateway.shareFile(
    botSeat("bot-1"),
    { id: "actor-1" },
    { path: "file.txt", maxBytes: MAX_SHARED_FILE_BYTES },
  );
  expect(result.bytes).toBe(3);
  expect(audit.length).toBe(1);
  const decision = audit[0]?.payload.decision as {
    mode: string;
    source: string;
    rule?: string;
    matched?: string;
    carriedOut: boolean;
  };
  expect(decision.mode).toBe("dry-run");
  expect(decision.source).toBe("deny");
  expect(decision.rule ?? decision.matched).toContain("download_file");
  expect(decision.carriedOut).toBe(true);
  expect(audit[0]?.eventType).toBe("computer.action_refused");
});
