import { beforeEach, describe, expect, test } from "bun:test";
import { A2UI_CATALOG } from "@openbot/shared/a2ui-catalog";
import {
  fillRunParts,
  RUN_PARTS,
  RUN_PARTS_NEEDED,
  RUN_PARTS_NEEDED_TYPE,
} from "@openbot/shared/run-parts";
import { QueryClient } from "@tanstack/react-query";
import { forgetHeldRunParts, partsByReference } from "@/lib/copilot/run-parts";
import { deploymentKeys } from "@/lib/deployment/queries";

function sampleRun(runId: string) {
  return {
    threadId: "thread-1",
    runId,
    state: {},
    messages: [{ id: `msg-${runId}`, role: "user", content: "Hello" }],
    tools: Array.from({ length: 35 }, (_, i) => ({
      name: `tool_${i}`,
      description: `Tool description ${i} `.repeat(20),
      parameters: { type: "object", properties: {} },
    })),
    context: [
      {
        description: "Design skill",
        value: "Design guidelines ".repeat(200),
      },
    ],
    forwardedProps: {
      copilotkit: {
        ui: {
          "1.0": {
            supportedCatalogIds: ["turno/ui@1"],
            inlineCatalogs: [A2UI_CATALOG],
          },
        },
      },
    },
  };
}

describe("client partsByReference fetch wrapper (#765)", () => {
  const serverHeld = new Map<string, string>();
  const wireBodies: string[] = [];
  const reconstructedBodies: string[] = [];
  let queries: QueryClient;

  beforeEach(() => {
    serverHeld.clear();
    wireBodies.length = 0;
    reconstructedBodies.length = 0;
    forgetHeldRunParts();
    queries = new QueryClient();
    queries.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      runPartsByReference: true,
      runStateByReference: true,
    });
  });

  function fakeServerFetch() {
    return async (_url: string, init?: RequestInit): Promise<Response> => {
      const raw = String(init?.body ?? "{}");
      wireBodies.push(raw);
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const filled = await fillRunParts(parsed, async (hash) =>
        serverHeld.get(hash),
      );
      if (filled.outcome === "needed") {
        return new Response(
          JSON.stringify({
            type: RUN_PARTS_NEEDED_TYPE,
            title: "Some of this run's parts aren't here.",
            status: 409,
            code: RUN_PARTS_NEEDED,
            parts: filled.parts,
          }),
          {
            status: 409,
            headers: { "content-type": "application/problem+json" },
          },
        );
      }
      if (filled.outcome === "filled") {
        for (const item of filled.keep) serverHeld.set(item.hash, item.json);
        reconstructedBodies.push(JSON.stringify(filled.body));
      } else {
        reconstructedBodies.push(raw);
      }
      return new Response("data: {}\n\n", {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    };
  }

  test("sends 1st run with full values, 2nd run by SHA-256 hash only, and automatically resends whole when server forgets a hash", async () => {
    const send = partsByReference(fakeServerFetch(), queries);
    const run1 = sampleRun("run-1");
    const run1Raw = JSON.stringify(run1);

    const res1 = await send("http://localhost/api/runtime/agent/bot/run", {
      method: "POST",
      body: run1Raw,
    });
    expect(res1.status).toBe(200);
    expect(wireBodies).toHaveLength(1);
    expect(reconstructedBodies[0]).toBe(run1Raw);

    // 2nd run: sent by hash alone, under 2 KB instead of ~119 KB.
    const run2 = sampleRun("run-2");
    const run2Raw = JSON.stringify(run2);
    const res2 = await send("http://localhost/api/runtime/agent/bot/run", {
      method: "POST",
      body: run2Raw,
    });
    expect(res2.status).toBe(200);
    expect(wireBodies).toHaveLength(2);
    expect(wireBodies[1]!.length).toBeLessThan(2_000);
    expect(run2Raw.length).toBeGreaterThan(100_000);
    expect(reconstructedBodies[1]).toBe(run2Raw);

    // Simulate server restart / eviction / unknown hash: client resends whole automatically.
    serverHeld.clear();
    const run3 = sampleRun("run-3");
    const run3Raw = JSON.stringify(run3);
    const res3 = await send("http://localhost/api/runtime/agent/bot/run", {
      method: "POST",
      body: run3Raw,
    });
    expect(res3.status).toBe(200);
    // Two wire requests were made for run-3: the hash-only attempt (409) and the automatic full retry (200).
    expect(wireBodies).toHaveLength(4);
    const retryBody = JSON.parse(wireBodies[3]!) as {
      context: Record<string, Record<string, { value?: unknown }>>;
    };
    expect(retryBody.context[RUN_PARTS]?.tools?.value).toBeDefined();
    expect(retryBody.context[RUN_PARTS]?.context?.value).toBeDefined();
    expect(retryBody.context[RUN_PARTS]?.catalog?.value).toBeDefined();
    expect(reconstructedBodies[2]).toBe(run3Raw);
  });
});
