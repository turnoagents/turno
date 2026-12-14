import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { SecretStore, UsableSecret } from "../src/secrets/store";
import { createSecretTool, secretToolResult } from "../src/secrets/tool";

/**
 * `request_secret`: the two endings, and what the model is allowed to see.
 *
 * The interesting cases are the ones that decide whether a saved secret is reusable at all:
 *
 *  - a name already saved answers at once, with a path and no card (the "tomorrow" case);
 *  - a name not saved pauses on a card, and the suspension names the request rather than the value;
 *  - `replace` always asks, even when a value exists;
 *  - nothing the tool returns, in any branch, contains the secret.
 */
const VALUE = "sk-live-very-secret";

function world(options: { saved?: UsableSecret | null } = {}) {
  const written: Array<{ secretId: string; name: string; value: string }> = [];
  const requested: Array<{ name: string; scope: string }> = [];
  const audited: Array<{
    eventType: string;
    payload: Record<string, unknown>;
  }> = [];
  const store = {
    materialize: async () => options.saved ?? null,
    openRequest: async (input: { name: string; scope: "person" | "agent" }) => {
      requested.push({ name: input.name, scope: input.scope });
      return { id: "request-1", name: input.name };
    },
  } as unknown as SecretStore;
  const tool = createSecretTool({
    store,
    materialize: async (input) => {
      written.push({
        secretId: input.secretId,
        name: input.name,
        value: input.value,
      });
      return {
        path: `/var/lib/openbot-secrets/${input.secretId}/${input.name}`,
      };
    },
    forget: async () => undefined,
    ownerUserId: "ana",
    botId: "bot-1",
    threadId: "thread-1",
    auditStore: {
      insert: async (event: {
        eventType: string;
        payload: Record<string, unknown>;
      }) => {
        audited.push({ eventType: event.eventType, payload: event.payload });
      },
    } as never,
  });
  return { tool, written, requested, audited };
}

const run = (tool: ReturnType<typeof world>["tool"], input: unknown) =>
  tool.execute(input, {
    toolCallId: "call-1",
    signal: new AbortController().signal,
  });

describe("a secret that is already saved", () => {
  test("answers at once with a path, and draws no card", async () => {
    const w = world({
      saved: {
        id: "secret-1",
        name: "STRIPE_API_KEY",
        scope: "person",
        value: VALUE,
      },
    });
    const result = (await run(w.tool, {
      name: "STRIPE_API_KEY",
      title: "Stripe",
      scope: "person",
    })) as { status: string; path: string };
    expect(result.status).toBe("saved");
    expect(result.path).toBe(
      "/var/lib/openbot-secrets/secret-1/STRIPE_API_KEY",
    );
    // The value went to the file, and the card never opened.
    expect(w.written).toEqual([
      { secretId: "secret-1", name: "STRIPE_API_KEY", value: VALUE },
    ]);
    expect(w.requested).toEqual([]);
    expect(w.audited.map((entry) => entry.eventType)).toEqual(["secret.used"]);
  });

  test("nothing it returns carries the value", async () => {
    const w = world({
      saved: {
        id: "secret-1",
        name: "STRIPE_API_KEY",
        scope: "person",
        value: VALUE,
      },
    });
    const result = await run(w.tool, {
      name: "STRIPE_API_KEY",
      title: "Stripe",
      scope: "person",
    });
    expect(JSON.stringify(result)).not.toContain(VALUE);
  });
});

describe("the turn's cleanup", () => {
  test("removes the file the tool materialised, and the value goes with it", async () => {
    const root = await mkdtemp(join(tmpdir(), "secret-tool-cleanup-"));
    const directory = join(root, "secret-1");
    const path = join(directory, "STRIPE_API_KEY");
    await mkdir(directory, { recursive: true });
    await writeFile(path, VALUE, "utf8");
    try {
      const tool = createSecretTool({
        store: {
          materialize: async () => ({
            id: "secret-1",
            name: "STRIPE_API_KEY",
            scope: "person",
            value: VALUE,
          }),
        } as unknown as SecretStore,
        materialize: async () => ({ path }),
        forget: async (secretId) => {
          await rm(join(root, secretId), { recursive: true, force: true });
        },
        ownerUserId: "ana",
        botId: "bot-1",
        threadId: "thread-1",
      });
      await run(tool, {
        name: "STRIPE_API_KEY",
        title: "Stripe",
        scope: "person",
      });
      expect(await readFile(path, "utf8")).toBe(VALUE);
      await tool.cleanup?.();
      await expect(readFile(path, "utf8")).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("a secret that is not saved", () => {
  test("pauses the turn on a card, and the suspension names the request, not the value", async () => {
    const w = world();
    let thrown: unknown;
    try {
      await run(w.tool, {
        name: "STRIPE_API_KEY",
        title: "Stripe",
        scope: "person",
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(HeadlessToolSuspension);
    const suspension = thrown as HeadlessToolSuspension;
    expect(suspension.waiting).toMatchObject({
      kind: "secret_request",
      botId: "bot-1",
      requestId: "request-1",
    });
    expect(JSON.stringify(suspension.waiting)).not.toContain(VALUE);
    expect(w.requested).toEqual([{ name: "STRIPE_API_KEY", scope: "person" }]);
    expect(w.audited.map((entry) => entry.eventType)).toEqual([
      "secret.requested",
    ]);
  });

  test("replace asks even when a value exists", async () => {
    const w = world({
      saved: {
        id: "secret-1",
        name: "STRIPE_API_KEY",
        scope: "person",
        value: VALUE,
      },
    });
    await expect(
      run(w.tool, {
        name: "STRIPE_API_KEY",
        title: "Stripe",
        scope: "person",
        replace: true,
      }),
    ).rejects.toBeInstanceOf(HeadlessToolSuspension);
    expect(w.written).toEqual([]);
    expect(w.requested).toHaveLength(1);
  });

  test("without a conversation it says so rather than opening a card nowhere", async () => {
    const tool = createSecretTool({
      store: { materialize: async () => null } as unknown as SecretStore,
      materialize: async () => ({ path: "/never" }),
      forget: async () => undefined,
      ownerUserId: "ana",
      botId: "bot-1",
      threadId: null,
    });
    const result = (await run(tool, {
      name: "STRIPE_API_KEY",
      title: "Stripe",
      scope: "person",
    })) as { status: string };
    expect(result.status).toBe("unavailable");
  });

  test("a name that is not a variable name is refused before anything happens", async () => {
    /*
     * The schema is what the model is offered; this handler also runs for a replayed call, so the rule
     * has to hold here too. It answers like any other refusal — no throw, nothing written, no card.
     */
    const w = world();
    const result = (await run(w.tool, {
      name: "stripe key",
      title: "Stripe",
      scope: "person",
    })) as { status: string };
    expect(result.status).toBe("unavailable");
    expect(w.requested).toEqual([]);
    expect(w.written).toEqual([]);
  });
});

describe("the resumption", () => {
  test("carries the path for a saved answer", () => {
    expect(
      secretToolResult({
        status: "saved",
        name: "STRIPE_API_KEY",
        path: "/var/lib/openbot-secrets/secret-1/STRIPE_API_KEY",
      }),
    ).toMatchObject({ ok: true, status: "saved" });
  });

  test("a skipped answer tells the model to carry on without asking again", () => {
    const result = secretToolResult({
      status: "skipped",
      name: "STRIPE_API_KEY",
    });
    expect(result).toMatchObject({ ok: false, status: "skipped" });
    expect(String(result.note)).toContain("Do not ask for it in chat");
  });

  test("no branch of the resumption can carry a value, because it takes none", () => {
    // The signature only accepts a status, a name and a path: a value has nowhere to go.
    for (const status of [
      "saved",
      "skipped",
      "expired",
      "unavailable",
    ] as const)
      expect(
        JSON.stringify(secretToolResult({ status, name: "K" })),
      ).not.toContain(VALUE);
  });
});
