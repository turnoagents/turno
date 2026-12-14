import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHermesDisconnectAudit } from "../src/agents/hermes-disconnect-audit";
import {
  createHermesPoolClearer,
  hostPoolRunner,
} from "../src/agents/hermes-pool-clear";
import type { AuditEventInput, AuditStore } from "../src/audit";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});

async function home(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "hermes-pool-clear-"));
  dirs.push(dir);
  return dir;
}

const ok = (remaining: number, cleared: string[] = ["."]) =>
  JSON.stringify({ status: "ok", cleared, remaining });

test("the account is gone only when the script and every auth file agree", async () => {
  const root = await home();
  await writeFile(
    join(root, "auth.json"),
    JSON.stringify({
      providers: {},
      credential_pool: { anthropic: [{ id: "keep" }] },
    }),
  );
  const clearer = createHermesPoolClearer({
    home: root,
    provider: "openai-codex",
    run: async () => ok(0),
  });
  expect(await clearer.clear()).toEqual({ cleared: ["."] });
});

test("a script that reports success while a file still holds the entry is refused", async () => {
  const root = await home();
  await writeFile(
    join(root, "auth.json"),
    JSON.stringify({ credential_pool: { "openai-codex": [{ token: "x" }] } }),
  );
  const clearer = createHermesPoolClearer({
    home: root,
    provider: "openai-codex",
    run: async () => ok(0),
  });
  await expect(clearer.clear()).rejects.toThrow("pool entries");
});

test("a profile's own auth file is checked too", async () => {
  const root = await home();
  await mkdir(join(root, "profiles", "bot-a"), { recursive: true });
  await writeFile(
    join(root, "profiles", "bot-a", "auth.json"),
    JSON.stringify({ providers: { "openai-codex": { access_token: "x" } } }),
  );
  const clearer = createHermesPoolClearer({
    home: root,
    provider: "openai-codex",
    run: async () => ok(0, ["bot-a"]),
  });
  await expect(clearer.clear()).rejects.toThrow("provider state");
});

test("anything still resolvable is refused, whatever the file says", async () => {
  const root = await home();
  const clearer = createHermesPoolClearer({
    home: root,
    provider: "openai-codex",
    run: async () => ok(1),
  });
  await expect(clearer.clear()).rejects.toThrow("still resolves");
});

test("an unreadable or unexpected script result is refused", async () => {
  const root = await home();
  for (const stdout of [
    "",
    "not json",
    JSON.stringify({ status: "refused" }),
    JSON.stringify({ status: "ok", cleared: [], remaining: 0.5 }),
  ]) {
    const clearer = createHermesPoolClearer({
      home: root,
      provider: "openai-codex",
      run: async () => stdout,
    });
    await expect(clearer.clear()).rejects.toThrow();
  }
});

test("an invalid provider id is rejected before anything runs", () => {
  expect(() =>
    createHermesPoolClearer({
      home: "/unused",
      provider: "../../etc",
      run: async () => ok(0),
    }),
  ).toThrow("Invalid provider");
});

test("a Python that cannot start fails without echoing anything", async () => {
  const run = hostPoolRunner({
    python: "/nonexistent/hermes-python",
    source: "/nonexistent/source",
    script: "/nonexistent/hermes-pool-clear.py",
    home: "/nonexistent/home",
  });
  await expect(run("openai-codex")).rejects.toThrow("could not start");
});

test("the disconnect audit row uses the existing credential event and names the action", async () => {
  const rows: AuditEventInput[] = [];
  const store: AuditStore = {
    async insert(event) {
      rows.push(event);
    },
  };
  const audit = createHermesDisconnectAudit({
    store,
    installation: "company-a",
    provider: "openai-codex",
    actorUserId: "admin-1",
  });
  await audit.record("disconnected");
  await audit.record("failed");
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.eventType).toBe("credential.revoked");
    expect(row.targetType).toBe("model_account");
    expect(row.targetId).toBe("company-a:openai-codex");
    expect(row.actorUserId).toBe("admin-1");
    expect(row.payload).toMatchObject({
      action: "model_account.disconnect",
      installation: "company-a",
      provider: "openai-codex",
    });
  }
  expect(rows.map((row) => row.payload.outcome)).toEqual([
    "disconnected",
    "failed",
  ]);
});
