import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AntigravityLock,
  sha256File,
} from "../src/agents/antigravity-install";
import {
  antigravityLoginCode,
  createAntigravityPlanAccounts,
  emailInOutput,
  parseUsage,
  signInLink,
} from "../src/agents/antigravity-plan";

/**
 * The two properties the plan depends on: each account's CLI runs in its own folders (never the
 * machine's HOME or Keychain), and an account reads as connected only after its own login finishes.
 * The CLI is a fake; no Google session is touched.
 */

let base = "";
let binary = "";
let lock: AntigravityLock;

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "openbot-antigravity-plan-"));
  binary = join(base, "antigravity");
  writeFileSync(
    binary,
    `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "fixtures", "fake-antigravity.ts")}" "$@"\n`,
  );
  chmodSync(binary, 0o755);
  lock = {
    version: "test-1",
    platform: "darwin-arm64",
    url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/test/darwin-arm/cli.tar.gz",
    size: 0,
    archiveSha256: "0".repeat(64),
    binaryName: "antigravity",
    binarySha256: await sha256File(binary),
  };
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

function accounts(calls?: string) {
  return createAntigravityPlanAccounts({
    home: mkdtempSync(join(base, "home-")),
    executable: binary,
    path: process.env.PATH,
    lock,
    ...(calls ? { extraEnv: { FAKE_ANTIGRAVITY_CALLS: calls } } : {}),
  });
}

test("an account is connected only after its own Google login, and the token never leaves the folder", async () => {
  const plan = accounts();
  const added = await plan.add("alice", "Conta Google");
  expect(added.connected).toBeFalse();

  const login = await plan.login("alice", added.id);
  const finished = await plan.wait("alice", login.id);
  expect(finished?.status).toBe("done");
  expect(login.url ?? finished?.url ?? "").toContain(
    "https://accounts.google.com/",
  );

  const listed = await plan.list("alice");
  expect(listed.accounts[0]?.connected).toBeTrue();
  expect(listed.accounts[0]?.plan).toBe("Antigravity Starter Quota");

  const usage = await plan.usage("alice", added.id);
  expect(usage.unavailableReason).toBeNull();
  expect(usage.windows.map((window) => window.key)).toEqual(["week"]);
  expect(usage.windows[0]?.usedPercent).toBeCloseTo(1.08, 1);
  expect(JSON.stringify(usage)).not.toContain("fake-antigravity-access-token");

  // Signing out removes this account's folders, never the machine's own Google session.
  expect(await plan.logout("alice", added.id)).toBeTrue();
  expect((await plan.list("alice")).accounts[0]?.connected).toBeFalse();
});

test("two accounts never share HOME, app data or the gemini folder", async () => {
  const calls = join(base, "calls.jsonl");
  const plan = accounts(calls);
  const first = await plan.add("alice", "Primeira");
  const second = await plan.add("alice", "Segunda");

  for (const account of [first, second]) {
    const login = await plan.login("alice", account.id);
    expect((await plan.wait("alice", login.id))?.status).toBe("done");
  }

  const rows = readFileSync(calls, "utf8")
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as {
          home: string;
          app: string;
          gemini: string;
          geminiHome: string;
        },
    );
  const homes = new Set(rows.map((row) => row.home));
  const apps = new Set(rows.map((row) => row.app));
  const geminis = new Set(rows.map((row) => row.gemini));
  expect(homes.size).toBe(2);
  expect(apps.size).toBe(2);
  expect(geminis.size).toBe(2);
  // The machine's own HOME, where the operator's Keychain lives, is never given to a child.
  expect(homes.has(process.env.HOME as string)).toBeFalse();
  expect(rows.every((row) => row.geminiHome === row.gemini)).toBeTrue();
});

test("a failed direct login leaves the account disconnected", async () => {
  const plan = createAntigravityPlanAccounts({
    home: mkdtempSync(join(base, "home-fail-")),
    executable: binary,
    path: process.env.PATH,
    lock,
    extraEnv: { FAKE_ANTIGRAVITY_AUTH_MODE: "error" },
  });
  const added = await plan.add("alice", "Falha");
  const login = await plan.login("alice", added.id);
  expect((await plan.wait("alice", login.id))?.status).toBe("failed");
  expect((await plan.list("alice")).accounts[0]?.connected).toBeFalse();
});

test("another person cannot see, sign in or remove an account", async () => {
  const plan = accounts();
  const added = await plan.add("alice", "Só da Alice");
  expect((await plan.list("bob")).accounts).toHaveLength(0);
  await expect(plan.login("bob", added.id)).rejects.toThrow(
    "account_not_found",
  );
  expect(await plan.remove("bob", added.id)).toBeFalse();
  expect((await plan.list("alice")).accounts).toHaveLength(1);
});

test("an invalid label and a malformed code are refused", async () => {
  const plan = accounts();
  await expect(plan.add("alice", "")).rejects.toThrow("invalid_label");
  expect(antigravityLoginCode("short")).toBeNull();
  expect(antigravityLoginCode("a".repeat(4097))).toBeNull();
  expect(antigravityLoginCode("abc#state")).toBe("abc#state");
});

test("only Google pages are offered as a sign-in link", () => {
  expect(
    signInLink("Open https://accounts.google.com/o/oauth2/auth?x=1 now"),
  ).toBe("https://accounts.google.com/o/oauth2/auth?x=1");
  expect(signInLink("https://evil.example/steal")).toBeNull();
  expect(signInLink("https://accounts.google.com.evil.test/x")).toBeNull();
  expect(emailInOutput("Signed in as person@example.com.")).toBe(
    "person@example.com",
  );
});

test("usage without a recognizable window is unavailable, never guessed", () => {
  const answer = parseUsage('{"something":"new"}');
  expect(answer.windows).toEqual([]);
  expect(answer.unavailableReason).toBe("unavailable");
});

test("the account's ACP server starts, opens a session and answers a prompt", async () => {
  const plan = accounts();
  const added = await plan.add("alice", "ACP");
  const login = await plan.login("alice", added.id);
  expect((await plan.wait("alice", login.id))?.status).toBe("done");

  const folders = plan.dirs(added.id);
  const child = Bun.spawn(
    [
      binary,
      "acp",
      "--app-data-dir",
      folders.app,
      "--gemini-dir",
      folders.gemini,
    ],
    {
      env: {
        ...process.env,
        HOME: folders.home,
        GEMINI_HOME: folders.gemini,
        ANTIGRAVITY_EXECUTABLE_DATA_DIR: folders.app,
      } as Record<string, string>,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const stdin = child.stdin;
  if (!stdin || typeof stdin === "number") throw new Error("no stdin");
  const send = (message: unknown) =>
    stdin.write(`${JSON.stringify(message)}\n`);
  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "test", version: "1" },
    },
  });
  send({
    jsonrpc: "2.0",
    id: 2,
    method: "session/new",
    params: { cwd: folders.base, mcpServers: [] },
  });
  send({
    jsonrpc: "2.0",
    id: 3,
    method: "session/prompt",
    params: {
      sessionId: "fake-session",
      prompt: [{ type: "text", text: "Oi" }],
    },
  });
  stdin.end();
  const output = await new Response(
    child.stdout as ReadableStream<Uint8Array>,
  ).text();
  await child.exited;
  expect(output).toContain('"sessionId":"fake-session"');
  expect(output).toContain("resposta do plano");
});

test("a session without a login fails with account_disconnected and never opens a browser", async () => {
  const plan = accounts();
  const added = await plan.add("alice", "Sem sessão");
  const folders = plan.dirs(added.id);
  const openLog = join(base, "open-no-session.log");
  const fakeBin = mkdtempSync(join(base, "fakebin-"));
  writeFileSync(
    join(fakeBin, "open"),
    `#!/bin/sh\nprintf '%s\\n' "$@" >> "${openLog}"\nexit 1\n`,
    { mode: 0o755 },
  );
  chmodSync(join(fakeBin, "open"), 0o755);

  const child = Bun.spawn(
    [binary, "acp", "--app-data-dir", "../app", "--gemini-dir", folders.gemini],
    {
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH}`,
        HOME: folders.home,
        GEMINI_HOME: folders.gemini,
        ANTIGRAVITY_EXECUTABLE_DATA_DIR: folders.app,
      } as Record<string, string>,
      cwd: folders.base,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const stdin = child.stdin;
  if (!stdin || typeof stdin === "number") throw new Error("no stdin");
  stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    })}\n`,
  );
  stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "session/new",
      params: { cwd: folders.base, mcpServers: [] },
    })}\n`,
  );
  stdin.end();
  const output = await new Response(
    child.stdout as ReadableStream<Uint8Array>,
  ).text();
  await child.exited;
  expect(output).toContain("Authentication required");
  expect(output).not.toContain('"sessionId"');
  expect(existsSync(openLog)).toBeFalse();
});
