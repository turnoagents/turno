import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createClaudeCodeAccounts } from "../src/agents/claude-code.ts";
import { createGrokAccounts } from "../src/agents/grok-code.ts";
import type { Actor } from "../src/auth/actor.ts";
import { createModelAccountsRoutes } from "../src/model-accounts/routes.ts";
import { createUsageCache } from "../src/model-accounts/usage-cache.ts";

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeFakeClaudeCli(
  dir: string,
  counterPath: string,
  delayMs = 0,
): string {
  const bin = join(dir, "fake-claude.sh");
  writeFileSync(
    bin,
    `#!/bin/sh
echo "call:$*" >> "${counterPath}"
${delayMs > 0 ? `sleep ${(delayMs / 1000).toFixed(3)}` : ""}
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then
  if [ -f "$CLAUDE_CONFIG_DIR/.credentials.json" ]; then
    printf '{"loggedIn":true,"email":"alice@claude.test","plan":"max"}\\n'
  else
    printf '{"loggedIn":false}\\n'
  fi
  exit 0
fi
if [ "$1" = "auth" ] && [ "$2" = "logout" ]; then
  rm -f "$CLAUDE_CONFIG_DIR/.credentials.json"
  exit 0
fi
exit 0
`,
  );
  chmodSync(bin, 0o755);
  return bin;
}

function makeFakeGrokCli(
  dir: string,
  counterPath: string,
  delayMs = 0,
): string {
  const bin = join(dir, "fake-grok.ts");
  writeFileSync(
    bin,
    `#!/usr/bin/env bun
import { appendFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(counterPath)}, \`spawn:\${args.join(" ")}\\n\`);
if (${delayMs} > 0) await Bun.sleep(${delayMs});

if (args[0] === "logout") {
  const home = process.env.GROK_HOME || "";
  if (home) rmSync(join(home, "auth.json"), { force: true });
  process.exit(0);
}

if (args[0] === "agent" && args[1] === "stdio") {
  const reader = Bun.stdin.stream().getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    for (;;) {
      const nl = buf.indexOf("\\n");
      if (nl === -1) break;
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.method === "initialize") {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
      } else if (msg.method === "x.ai/auth/info") {
        appendFileSync(${JSON.stringify(counterPath)}, "rpc:x.ai/auth/info\\n");
        process.stdout.write(
          JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { email: "alice@x.test" } }) + "\\n",
        );
      } else if (msg.method === "x.ai/billing") {
        appendFileSync(${JSON.stringify(counterPath)}, "rpc:x.ai/billing\\n");
        process.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { planName: "SuperGrok", usedPercent: 12 },
          }) + "\\n",
        );
      }
    }
  }
}
`,
  );
  chmodSync(bin, 0o755);
  return bin;
}

function readLines(path: string): string[] {
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

describe("#757 claudeAccounts & grokAccounts 60s SWR list cache", () => {
  test("claudeAccounts.list caches for 60s, serves stale-while-revalidate after 60s, and invalidates on mutations", async () => {
    const dir = tempDir("claude-cache-757-");
    const counter = join(dir, "claude-calls.log");
    const cli = makeFakeClaudeCli(dir, counter);
    let clock = 1_000_000;

    const claude = createClaudeCodeAccounts({
      home: dir,
      executable: cli,
      now: () => clock,
      listCacheTtlMs: 60_000,
    });

    try {
      const added = await claude.add("alice", "Claude Pessoal");
      writeFileSync(
        join(claude.dirs(added.id).auth, ".credentials.json"),
        JSON.stringify({
          claudeAiOauth: {
            accessToken: "tok",
            refreshToken: "ref",
            expiresAt: clock + 3_600_000,
          },
        }),
      );
      writeFileSync(counter, "");

      // First list populates cache (1 CLI spawn).
      const first = await claude.list("alice");
      expect(first.accounts).toHaveLength(1);
      expect(first.accounts[0]?.connected).toBe(true);
      expect(readLines(counter)).toHaveLength(1);

      // Second list within 60s hits cache (0 extra CLI spawns).
      clock += 30_000;
      const second = await claude.list("alice");
      expect(second.accounts[0]?.connected).toBe(true);
      expect(readLines(counter)).toHaveLength(1);

      // Fast existence check never spawns CLI.
      expect(await claude.hasAccount("alice", added.id)).toBe(true);
      expect(await claude.hasAccount("alice", "non-existent")).toBe(false);
      expect(readLines(counter)).toHaveLength(1);

      // After 60s, list returns stale immediately and refreshes in background.
      clock += 31_000;
      const stale = await claude.list("alice");
      expect(stale.accounts[0]?.connected).toBe(true);
      // Wait briefly for background refresh to complete.
      await Bun.sleep(150);
      expect(readLines(counter)).toHaveLength(2);

      // Logout invalidates cache so next list reflects disconnected state immediately.
      await claude.logout("alice", added.id);
      const afterLogout = await claude.list("alice");
      expect(afterLogout.accounts[0]?.connected).toBe(false);

      // Explicit invalidateList clears cache.
      const beforeInvalidate = readLines(counter).length;
      claude.invalidateList("alice");
      await claude.list("alice");
      expect(readLines(counter).length).toBeGreaterThan(beforeInvalidate);
    } finally {
      claude.stop();
    }
  });

  test("grokAccounts.list never calls x.ai/billing, caches for 60s SWR, and invalidates on remove/logout", async () => {
    const dir = tempDir("grok-cache-757-");
    const counter = join(dir, "grok-calls.log");
    const cli = makeFakeGrokCli(dir, counter);
    let clock = 2_000_000;

    const grok = createGrokAccounts({
      home: dir,
      executable: cli,
      now: () => clock,
      listCacheTtlMs: 60_000,
    });

    try {
      const added = await grok.add("alice", "Grok Pessoal");
      writeFileSync(
        join(grok.dirs(added.id).auth, "auth.json"),
        JSON.stringify({ access_token: "fake-xai-token" }),
      );
      writeFileSync(counter, "");

      const first = await grok.list("alice");
      expect(first.accounts).toHaveLength(1);
      expect(first.accounts[0]?.connected).toBe(true);
      expect(first.accounts[0]?.email).toBe("alice@x.test");
      expect(first.accounts[0]?.plan).toBeNull();
      const firstLines = readLines(counter);
      expect(firstLines.filter((l) => l === "rpc:x.ai/auth/info")).toHaveLength(
        1,
      );
      expect(firstLines.filter((l) => l === "rpc:x.ai/billing")).toHaveLength(
        0,
      );

      // Second list within 60s hits cache (0 extra spawns, 0 billing calls).
      clock += 20_000;
      const second = await grok.list("alice");
      expect(second.accounts[0]?.email).toBe("alice@x.test");
      expect(readLines(counter)).toHaveLength(firstLines.length);

      // Fast existence check never spawns CLI.
      expect(await grok.hasAccount("alice", added.id)).toBe(true);
      expect(await grok.hasAccount("alice", "missing")).toBe(false);
      expect(readLines(counter)).toHaveLength(firstLines.length);

      // After 60s, SWR serves cached value and revalidates in background.
      clock += 45_000;
      await grok.list("alice");
      await Bun.sleep(250);
      const afterRefresh = readLines(counter);
      expect(
        afterRefresh.filter((l) => l === "rpc:x.ai/auth/info"),
      ).toHaveLength(2);
      expect(afterRefresh.filter((l) => l === "rpc:x.ai/billing")).toHaveLength(
        0,
      );

      // Remove invalidates cache immediately.
      await grok.remove("alice", added.id);
      const afterRemove = await grok.list("alice");
      expect(afterRemove.accounts).toHaveLength(0);
    } finally {
      grok.stop();
    }
  });

  test("Settings -> AI (GET /api/me/model-accounts) and quota route avoid slow CLI spawns on cached/cold reads", async () => {
    const dir = tempDir("routes-cache-757-");
    const claudeLog = join(dir, "claude.log");
    const grokLog = join(dir, "grok.log");
    const claudeCli = makeFakeClaudeCli(dir, claudeLog, 250);
    const grokCli = makeFakeGrokCli(dir, grokLog, 250);

    const claude = createClaudeCodeAccounts({
      home: dir,
      executable: claudeCli,
      listCacheTtlMs: 60_000,
    });
    const grok = createGrokAccounts({
      home: dir,
      executable: grokCli,
      listCacheTtlMs: 60_000,
    });

    try {
      const cAcc = await claude.add("alice", "Claude");
      writeFileSync(
        join(claude.dirs(cAcc.id).auth, ".credentials.json"),
        JSON.stringify({
          claudeAiOauth: {
            accessToken: "tok",
            refreshToken: "ref",
            expiresAt: Date.now() + 3_600_000,
          },
        }),
      );
      const gAcc = await grok.add("alice", "Grok");
      writeFileSync(
        join(grok.dirs(gAcc.id).auth, "auth.json"),
        JSON.stringify({ access_token: "fake-xai-token" }),
      );
      writeFileSync(claudeLog, "");
      writeFileSync(grokLog, "");

      const app = new Hono<{ Variables: { actor: Actor } }>();
      app.use("*", async (c, next) => {
        c.set("actor", {
          id: "alice",
          email: "alice@example.com",
          name: "Alice",
          role: "admin",
        });
        await next();
      });

      const claudeUsage = createUsageCache(async () => ({
        plan: "max",
        source: "oauth_usage_api",
        windows: [],
        details: [],
        unavailableReason: null,
        needsReconnect: false,
      }));
      const grokUsage = createUsageCache(async () => ({
        plan: "SuperGrok",
        source: "xai_billing_acp",
        windows: [],
        details: [],
        unavailableReason: null,
      }));

      const fakePool = {
        homeFor: async () => dir,
        invoke: async () => ({ providers: [] }),
      } as unknown as Parameters<typeof createModelAccountsRoutes>[0]["pool"];
      const fakeStore = {
        list: async () => [],
        get: async () => null,
        save: async () => {},
        remove: async () => false,
        rename: async () => null,
        setPriority: async () => {},
        strategies: async () => new Map(),
        setStrategy: async () => {},
      } as unknown as Parameters<typeof createModelAccountsRoutes>[0]["store"];

      app.route(
        "/api/me/model-accounts",
        createModelAccountsRoutes({
          pool: fakePool,
          store: fakeStore,
          requireUser: async (_c, next) => {
            await next();
          },
          personalEnabled: () => true,
          company: false,
          readPool: async () => ({
            accounts: [],
            strategy: "fill_first",
            createdId: null,
          }),
          claudeCode: claude,
          grokCode: grok,
          claudeUsage,
          grokUsage,
        }),
      );

      // Quota check on cold list cache uses hasAccount (0 CLI status spawns, < 50ms).
      const tQuota0 = performance.now();
      const qRes = await app.request(
        `/api/me/model-accounts/${encodeURIComponent(`claude-code:${cAcc.id}`)}/quota`,
        { method: "POST" },
      );
      const tQuotaMs = performance.now() - tQuota0;
      if (qRes.status !== 200) {
        throw new Error(
          `quota status=${qRes.status} body=${await qRes.text()}`,
        );
      }
      expect(qRes.status).toBe(200);
      expect(tQuotaMs).toBeLessThan(100);
      expect(readLines(claudeLog)).toHaveLength(0);

      // Cold GET /api/me/model-accounts runs Claude + Grok in parallel (~250ms, not 500ms+serial).
      const tCold0 = performance.now();
      const coldRes = await app.request("/api/me/model-accounts");
      const tColdMs = performance.now() - tCold0;
      expect(coldRes.status).toBe(200);
      const coldBody = (await coldRes.json()) as {
        accounts: Array<{ id: string }>;
      };
      expect(coldBody.accounts).toHaveLength(2);

      // Warm GET /api/me/model-accounts serves from 60s SWR cache (< 50ms, 0 extra spawns).
      const claudeBeforeWarm = readLines(claudeLog).length;
      const grokBeforeWarm = readLines(grokLog).length;
      const tWarm0 = performance.now();
      const warmRes = await app.request("/api/me/model-accounts");
      const tWarmMs = performance.now() - tWarm0;
      expect(warmRes.status).toBe(200);
      expect(tWarmMs).toBeLessThan(50);
      expect(readLines(claudeLog).length).toBe(claudeBeforeWarm);
      expect(readLines(grokLog).length).toBe(grokBeforeWarm);
      expect(tWarmMs).toBeLessThan(tColdMs / 5);
    } finally {
      claude.stop();
      grok.stop();
    }
  });
});
