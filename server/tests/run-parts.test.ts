import { describe, expect, test } from "bun:test";
import { A2UI_CATALOG } from "@openbot/shared/a2ui-catalog";
import {
  byReference,
  fillRunParts,
  RUN_PARTS,
  RUN_PARTS_NEEDED,
  runPartHash,
} from "@openbot/shared/run-parts";
import {
  createRunPartsStore,
  resolveRunPartsRequest,
  runPartsScopeFor,
} from "../src/run-parts-store";

function productionSizedRun() {
  const tools = Array.from({ length: 42 }, (_, index) => ({
    name: `tool_${index}`,
    description:
      `Execute action ${index} on the connected workspace and return the full structured record.`.repeat(
        6,
      ),
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Target record identifier." },
        query: { type: "string", description: "Filter expression." },
      },
      required: ["id"],
    },
  }));
  const context = [
    {
      description: "Generative UI design skill",
      value:
        "Use clean typography, clear hierarchy and responsive cards. ".repeat(
          600,
        ),
    },
  ];
  const state = {
    "ag-ui": { tools, context },
    copilotkit: { actions: tools, context },
    smallCounter: 3,
  };
  return {
    threadId: "thread-1",
    runId: "run-1",
    state,
    messages: [{ id: "m-1", role: "user", content: "What is on my calendar?" }],
    tools,
    context,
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

describe("run parts by SHA-256 reference (#765)", () => {
  test("first run sends full parts with hashes, second sends only hashes (< 5 KB vs ~298 KB), and reconstructs byte for byte", async () => {
    const store = createRunPartsStore();
    const aliceScope = runPartsScopeFor(
      "alice",
      new Request("http://localhost/api/runtime/agent/bot/run", {
        headers: { cookie: "session=alice-session-1" },
      }),
    );
    const whole = productionSizedRun();
    const wholeJson = JSON.stringify(whole);
    const wholeBytes = Buffer.byteLength(wholeJson, "utf8");
    expect(wholeBytes).toBeGreaterThan(250_000);

    // 1st run: client knows nothing is held yet, sends values + hashes.
    const heldByClient = new Set<string>();
    const firstWire = await byReference(
      whole,
      (hash) => heldByClient.has(hash),
      { stateHeld: (hash) => heldByClient.has(hash) },
    );
    expect(firstWire.carried.length).toBeGreaterThanOrEqual(4);

    const firstReq = new Request("http://localhost/api/runtime/agent/bot/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(firstWire.body),
    });
    const firstResolved = await resolveRunPartsRequest(
      firstReq,
      { method: "agent/run" },
      aliceScope,
      store,
    );
    expect(firstResolved.kind).toBe("filled");
    if (firstResolved.kind !== "filled") throw new Error("expected filled");
    expect(await firstResolved.request.text()).toBe(wholeJson);
    for (const hash of firstWire.carried) heldByClient.add(hash);

    // 2nd run: client sends only SHA-256 hashes.
    const secondWire = await byReference(
      whole,
      (hash) => heldByClient.has(hash),
      { stateHeld: (hash) => heldByClient.has(hash) },
    );
    expect(secondWire.carried).toEqual([]);
    const secondJson = JSON.stringify(secondWire.body);
    const secondBytes = Buffer.byteLength(secondJson, "utf8");
    expect(secondBytes).toBeLessThan(2_000);

    const secondReq = new Request(
      "http://localhost/api/runtime/agent/bot/run",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: secondJson,
      },
    );
    const secondResolved = await resolveRunPartsRequest(
      secondReq,
      { method: "agent/run" },
      aliceScope,
      store,
    );
    expect(secondResolved.kind).toBe("filled");
    if (secondResolved.kind !== "filled") throw new Error("expected filled");
    expect(await secondResolved.request.text()).toBe(wholeJson);
  });

  test("an unknown or expired hash returns 409 RUN_PARTS_NEEDED so the client automatically resends whole", async () => {
    let clock = 1_000;
    const store = createRunPartsStore({ ttlMs: 10_000, now: () => clock });
    const scope = runPartsScopeFor("alice");
    const whole = productionSizedRun();

    const firstWire = await byReference(whole, () => false);
    const firstResolved = await resolveRunPartsRequest(
      new Request("http://localhost/api/runtime/agent/bot/run", {
        method: "POST",
        body: JSON.stringify(firstWire.body),
      }),
      { method: "agent/run" },
      scope,
      store,
    );
    expect(firstResolved.kind).toBe("filled");

    // Advance past TTL so the stored parts expire.
    clock += 15_000;

    const hashOnlyWire = await byReference(whole, () => true);
    const neededResolved = await resolveRunPartsRequest(
      new Request("http://localhost/api/runtime/agent/bot/run", {
        method: "POST",
        body: JSON.stringify(hashOnlyWire.body),
      }),
      { method: "agent/run" },
      scope,
      store,
    );
    expect(neededResolved.kind).toBe("needed");
    if (neededResolved.kind !== "needed") throw new Error("expected needed");
    expect(neededResolved.response.status).toBe(409);
    const body = (await neededResolved.response.json()) as {
      code?: string;
      parts?: string[];
    };
    expect(body.code).toBe(RUN_PARTS_NEEDED);
    expect(body.parts?.sort()).toEqual(["catalog", "context", "tools"]);
  });

  test("security: a hash stored by one person or session is refused for another person or session", async () => {
    const store = createRunPartsStore();
    const aliceScope = runPartsScopeFor(
      "alice",
      new Request("http://localhost/api/runtime/agent/bot/run", {
        headers: { cookie: "session=alice-cookie" },
      }),
    );
    const bobScope = runPartsScopeFor(
      "bob",
      new Request("http://localhost/api/runtime/agent/bot/run", {
        headers: { cookie: "session=bob-cookie" },
      }),
    );
    const aliceOtherSession = runPartsScopeFor(
      "alice",
      new Request("http://localhost/api/runtime/agent/bot/run", {
        headers: { cookie: "session=alice-second-device" },
      }),
    );

    const whole = productionSizedRun();
    const firstWire = await byReference(whole, () => false);
    const storedForAlice = await resolveRunPartsRequest(
      new Request("http://localhost/api/runtime/agent/bot/run", {
        method: "POST",
        body: JSON.stringify(firstWire.body),
      }),
      { method: "agent/run" },
      aliceScope,
      store,
    );
    expect(storedForAlice.kind).toBe("filled");

    // Bob tries to reference Alice's hashes without values.
    const hashOnlyWire = await byReference(whole, () => true);
    const bobAttempt = await resolveRunPartsRequest(
      new Request("http://localhost/api/runtime/agent/bot/run", {
        method: "POST",
        body: JSON.stringify(hashOnlyWire.body),
      }),
      { method: "agent/run" },
      bobScope,
      store,
    );
    expect(bobAttempt.kind).toBe("needed");
    if (bobAttempt.kind === "needed") {
      expect(bobAttempt.response.status).toBe(409);
    }

    // Even a different session of Alice cannot read parts without re-sending them.
    const otherSessionAttempt = await resolveRunPartsRequest(
      new Request("http://localhost/api/runtime/agent/bot/run", {
        method: "POST",
        body: JSON.stringify(hashOnlyWire.body),
      }),
      { method: "agent/run" },
      aliceOtherSession,
      store,
    );
    expect(otherSessionAttempt.kind).toBe("needed");
  });

  test("storage ceiling evicts oldest entries in LRU order and never exceeds maxBytes or maxEntriesPerScope", async () => {
    const partA = JSON.stringify([
      { name: "tool_a", description: "A".repeat(400) },
    ]);
    const partB = JSON.stringify([
      { name: "tool_b", description: "B".repeat(400) },
    ]);
    const partC = JSON.stringify([
      { name: "tool_c", description: "C".repeat(400) },
    ]);
    const hashA = await runPartHash(JSON.parse(partA));
    const hashB = await runPartHash(JSON.parse(partB));
    const hashC = await runPartHash(JSON.parse(partC));

    const maxBytes =
      Buffer.byteLength(partA, "utf8") + Buffer.byteLength(partB, "utf8") + 10;
    const store = createRunPartsStore({ maxBytes, maxEntriesPerScope: 2 });
    const scope = runPartsScopeFor("alice");

    await store.put(scope, [
      { hash: hashA, json: partA },
      { hash: hashB, json: partB },
    ]);
    expect(store.stats().entries).toBe(2);
    expect(store.stats().bytes).toBeLessThanOrEqual(maxBytes);

    // Touch A so B becomes the least-recently-used entry.
    expect(await store.get(scope, hashA)).toBe(partA);

    // Adding C must evict B and keep A + C under maxBytes.
    await store.put(scope, [{ hash: hashC, json: partC }]);
    expect(store.stats().entries).toBe(2);
    expect(store.stats().bytes).toBeLessThanOrEqual(maxBytes);
    expect(await store.get(scope, hashA)).toBe(partA);
    expect(await store.get(scope, hashB)).toBeUndefined();
    expect(await store.get(scope, hashC)).toBe(partC);
  });

  test("refuses to cache a forged hash that does not match the part's value", async () => {
    const whole = productionSizedRun();
    const sent = await byReference(whole, () => false);
    const references = (sent.body.context as Record<string, unknown>)[
      RUN_PARTS
    ] as Record<string, { hash: string; value?: unknown }>;
    const tools = references.tools as { hash: string; value?: unknown };
    const other = references.context as { hash: string };
    tools.hash = other.hash;
    const filled = await fillRunParts(sent.body, async () => undefined);
    if (filled.outcome !== "filled") throw new Error(filled.outcome);
    expect(filled.keep.map((part) => part.hash)).not.toContain(
      await runPartHash(tools.value),
    );
  });
});
