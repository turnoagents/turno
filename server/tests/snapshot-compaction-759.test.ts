import { describe, expect, test } from "bun:test";
import type { AuditStore } from "../src/audit";
import { botSeat } from "../src/computer/computer-key";
import {
  createComputerGateway,
  invalidateSnapshotBaselines,
} from "../src/computer/gateway";
import { createSharedComputerProvider } from "../src/computer/provider";
import type { SnapshotElement } from "../src/computer/schema";
import { createInMemorySnapshotStore } from "../src/computer/snapshot-store";
import { fitHistoryForModel } from "../src/conversation/context-fit";

describe("browser snapshot diff reset on context compaction (#759)", () => {
  test("cutting history with context-fit forces the next /snapshot to return a full element list", async () => {
    const baseElements: SnapshotElement[] = [
      { ref: "e1", role: "textbox", name: "Company name", value: "" },
      { ref: "e2", role: "button", name: "Save changes" },
    ];
    let snapshotSeq = 0;
    let hasBaseline = false;
    const receivedBodies: Array<Record<string, unknown>> = [];

    const computer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/snapshot" && req.method === "POST") {
          const body = (await req.json().catch(() => ({}))) as {
            full?: boolean;
          };
          receivedBodies.push(body);
          snapshotSeq += 1;

          if (!hasBaseline || body.full === true) {
            hasBaseline = true;
            return Response.json({
              snapshotId: snapshotSeq,
              url: "https://crm.example/accounts/new",
              title: "Accounts",
              truncated: false,
              elements: baseElements,
            });
          }

          return Response.json({
            snapshotId: snapshotSeq,
            previousSnapshotId: snapshotSeq - 1,
            url: "https://crm.example/accounts/new",
            title: "Accounts",
            truncated: false,
            diff: true,
            notice: "Incremental update",
            added: [],
            changed: [
              {
                ref: "e1",
                role: "textbox",
                name: "Company name",
                value: "Northwind",
              },
            ],
            removed: [],
          });
        }
        return Response.json({ ok: true });
      },
    });

    try {
      const origin = `http://127.0.0.1:${computer.port}`;
      const provider = createSharedComputerProvider({ baseUrl: origin });
      const auditStore = {
        record: async () => "ev-1",
      } as unknown as AuditStore;
      const gateway = createComputerGateway({
        provider,
        auditStore,
        snapshotStore: createInMemorySnapshotStore(),
        policy: () => ({ rules: [] }),
        allowPrivateHosts: true,
      });
      const seat = botSeat("agent-759", { kind: "person", id: "u1" });

      // 1st read: full snapshot
      const snap1 = await gateway.snapshot(seat);
      expect(snap1.diff).toBeUndefined();
      expect(snap1.elements).toHaveLength(2);

      // 2nd read on the same page: incremental diff
      const snap2 = await gateway.snapshot(seat);
      expect(snap2.diff).toBe(true);
      expect(snap2.elements).toBeUndefined();
      expect(snap2.changed).toHaveLength(1);

      // Simulate safety cut by context-fit dropping older turns (including the full snapshot)
      const longHistory = Array.from({ length: 40 }, (_, i) => ({
        id: `m-${i}`,
        role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
        content: `Turn ${i}: ${"x".repeat(600)}`,
      }));
      const fit = fitHistoryForModel({
        messages: longHistory,
        provider: "openai",
        model: "gpt-4o",
        contextWindow: 4_000,
        maxOutputTokens: 500,
        reservedTokens: 500,
      });
      expect(fit.compacted).toBe(true);
      if (fit.compacted) invalidateSnapshotBaselines(seat.botId);

      // 3rd read after compaction: gateway asks for { full: true } and returns the full element list
      const snap3 = await gateway.snapshot(seat);
      expect(snap3.diff).toBeUndefined();
      expect(snap3.elements).toHaveLength(2);
      expect(receivedBodies[2]).toEqual({ full: true });

      // 4th read after the new baseline: incremental diff resumes normally
      const snap4 = await gateway.snapshot(seat);
      expect(snap4.diff).toBe(true);
      expect(receivedBodies[3]).toEqual({});
    } finally {
      computer.stop(true);
    }
  });
});
