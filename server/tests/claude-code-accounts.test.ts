import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClaudeCodeAccounts } from "../src/agents/claude-code";

/**
 * The Claude Plan accounts, against a fake of the official `claude` auth surface. Nothing here
 * speaks the OAuth protocol: the CLI prints a page, takes the pasted code, writes its own
 * credential and answers `auth status --json`, exactly as the real one does.
 *
 * The credential the fake writes is asserted never to appear in any answer this module returns.
 */

const FAKE_TOKEN = "fake-access-token";
/** Each test gets its own home, so parallel tests never read one another's accounts.json. */
let base = "";
let calls = "";

function fixture(name: string): string {
  const folder = join(base, name);
  mkdirSync(folder, { recursive: true });
  return folder;
}

function accounts(
  executable: string,
  overrides: Partial<{
    startupMs: number;
    completeMs: number;
    usageHelper: string;
    home: string;
    systemHome: string;
  }> = {},
): ReturnType<typeof createClaudeCodeAccounts> {
  const home = overrides.home ?? mkdtempSync(join(base, "home-"));
  return createClaudeCodeAccounts({
    home,
    executable,
    path: process.env.PATH,
    ...(overrides.usageHelper
      ? {
          usageHelper: overrides.usageHelper,
          usageHelperArgs: [],
          python: process.execPath,
          hermesSource: "",
        }
      : {}),
    ...overrides,
  });
}

function withMode(mode: string): string {
  // One wrapper per mode, so parallel tests never share an environment variable.
  const folder = fixture(`mode-${mode}`);
  const wrapper = join(folder, "claude");
  writeFileSync(
    wrapper,
    `#!/bin/sh\nFAKE_CLAUDE_MODE=${mode} FAKE_CLAUDE_CALLS="${calls}" exec bun "${join(import.meta.dir, "fixtures", "fake-claude.ts")}" "$@"\n`,
  );
  chmodSync(wrapper, 0o755);
  return wrapper;
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "openbot-claude-code-"));
  calls = join(base, "calls.jsonl");
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

test("a new account gets its own folders, empty until the CLI signs in", async () => {
  const claude = accounts(withMode("happy"));
  const created = await claude.add("alice", "Claude Pessoal");
  expect(created.connected).toBe(false);
  expect(created.label).toBe("Claude Pessoal");
  const dirs = claude.dirs(created.id);
  expect(existsSync(dirs.auth)).toBe(true);
  expect(existsSync(dirs.home)).toBe(true);
  expect(await claude.hasLogin(created.id)).toBe(false);
  const listed = await claude.list("alice");
  expect(listed.installed).toBe(true);
  expect(listed.accounts.map((account) => account.id)).toEqual([created.id]);
});

test("the login shows the CLI's own page, takes the pasted code and confirms with auth status", async () => {
  const executable = withMode("happy");
  const claude = accounts(executable);
  const account = await claude.add("alice", "Conta A");
  const login = await claude.login("alice", account.id);
  expect(login.status).toBe("authorize");
  expect(login.url?.startsWith("https://claude.ai/oauth/authorize?")).toBe(
    true,
  );
  // Only the page is shown: the module never builds an authorization request of its own.
  const sent = await claude.code("alice", login.id, "alice-code#fake-state");
  expect(sent.accepted).toBe(true);
  const result = await claude.wait("alice", login.id);
  expect(result?.status).toBe("done");
  expect(result?.error).toBeNull();
  const listed = await claude.list("alice");
  const [stored] = listed.accounts;
  expect(stored?.connected).toBe(true);
  expect(stored?.email).toBe("claude@example.com");
  expect(stored?.authMethod).toBe("claude.ai");
  expect(stored?.plan).toBe("max");
  // The credential is the CLI's, in its folder, and nothing this module answers carries it.
  const credential = readFileSync(
    join(claude.dirs(account.id).auth, ".credentials.json"),
    "utf8",
  );
  expect(credential).toContain(FAKE_TOKEN);
  expect(JSON.stringify({ login, result, listed })).not.toContain(FAKE_TOKEN);
  expect(credential).not.toContain('"mode": "0644"');
  const mode = readFileSync(
    join(claude.dirs(account.id).auth, ".credentials.json"),
  ).length;
  expect(mode).toBeGreaterThan(0);
});

test("a code the CLI refuses fails the login instead of leaving it waiting", async () => {
  const claude = accounts(withMode("wrong-code"));
  const account = await claude.add("alice", "Conta B");
  const login = await claude.login("alice", account.id);
  expect(login.status).toBe("authorize");
  const sent = await claude.code("alice", login.id, "wrong-code-here");
  expect(sent.accepted).toBe(true);
  const result = await claude.wait("alice", login.id);
  expect(result?.status).toBe("failed");
  expect(result?.error).toBe("cli_failed");
  expect((await claude.list("alice")).accounts[0]?.connected).toBe(false);
});

test("a malformed code is refused before it reaches the CLI", async () => {
  const claude = accounts(withMode("happy"));
  const account = await claude.add("alice", "Conta C");
  const login = await claude.login("alice", account.id);
  const sent = await claude.code("alice", login.id, "ab");
  expect(sent.accepted).toBe(false);
  expect(sent.error).toBe("invalid_code");
  // A second code only fits a login that is still waiting for one.
  await claude.code("alice", login.id, "alice-code#state");
  expect((await claude.code("alice", login.id, "alice-code#state")).error).toBe(
    "not_awaiting_code",
  );
  claude.cancel(login.id);
});

test("a CLI that never prints a page fails in bounded time instead of holding the home", async () => {
  const claude = accounts(withMode("hang-link"), { startupMs: 300 });
  const account = await claude.add("alice", "Conta D");
  const login = await claude.login("alice", account.id);
  expect(login.status).toBe("failed");
  expect(login.error).toBe("no_link");
  // The home is free again: the same account may start a sign-in at once.
  const again = await claude.login("alice", account.id);
  expect(again.status).toBe("failed");
  expect(again.error).toBe("no_link");
});

test("a CLI that hangs after the code fails instead of waiting forever", async () => {
  const claude = accounts(withMode("hang-after-code"), { completeMs: 400 });
  const account = await claude.add("alice", "Conta E");
  const login = await claude.login("alice", account.id);
  await claude.code("alice", login.id, "alice-code#state");
  const result = await claude.wait("alice", login.id);
  expect(result?.status).toBe("failed");
  expect(result?.error).toBe("cli_failed");
});

test("two accounts never share a credential folder, and signing out one leaves the other", async () => {
  const claude = accounts(withMode("happy"));
  const first = await claude.add("alice", "Primeira");
  const second = await claude.add("alice", "Segunda");
  expect(claude.dirs(first.id).auth).not.toBe(claude.dirs(second.id).auth);
  // Two different Claude accounts: the same e-mail twice is one account (see the twin test).
  for (const [account, who] of [
    [first, "first"],
    [second, "second"],
  ] as const) {
    const login = await claude.login("alice", account.id);
    await claude.code("alice", login.id, `alice-code:${who}#state`);
    expect((await claude.wait("alice", login.id))?.status).toBe("done");
  }
  expect((await claude.list("alice")).accounts.every((a) => a.connected)).toBe(
    true,
  );
  expect(await claude.logout("alice", first.id)).toBe(true);
  const listed = await claude.list("alice");
  expect(listed.accounts.find((a) => a.id === first.id)?.connected).toBe(false);
  expect(listed.accounts.find((a) => a.id === second.id)?.connected).toBe(true);
  /*
   * TAKING THE ACCOUNT OFF TAKES ITS LOGIN OFF (#467 review v3, point 4). It used to keep the
   * folder "in case the CLI still needs it", which left a live token for an account the person had
   * removed — and a read in flight could restore it. The folder is the account's own, so it goes.
   */
  expect(await claude.remove("alice", second.id)).toBe(true);
  expect(existsSync(claude.dirs(second.id).auth)).toBe(false);
}, 20_000);

test("the CLI is run with the account's own HOME and CLAUDE_CONFIG_DIR", async () => {
  const claude = accounts(withMode("happy"));
  const account = await claude.add("alice", "Conta F");
  const login = await claude.login("alice", account.id);
  await claude.code("alice", login.id, "alice-code#state");
  await claude.wait("alice", login.id);
  // The fake records where it ran; the folder it was given is the account's, never the operator's.
  // Its last two calls are the login and the confirmation, both on this account's folders.
  const entries = readFileSync(calls, "utf8")
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as { argv: string[]; home: string; configDir: string },
    )
    .filter(
      (entry) =>
        entry.configDir === claude.dirs(account.id).auth &&
        entry.argv[0] === "auth",
    );
  expect(entries.at(-1)?.argv).toEqual(["auth", "status", "--json"]);
  expect(
    entries.every((entry) => entry.home === claude.dirs(account.id).home),
  ).toBe(true);
});

test("a sign-in finished in the browser settles as done, with no pasted code", async () => {
  const claude = accounts(withMode("callback"));
  const account = await claude.add("alice", "Conta H");
  const login = await claude.login("alice", account.id);
  const deadline = Date.now() + 15_000;
  let status = login.status;
  while (Date.now() < deadline && status !== "done" && status !== "failed") {
    await new Promise((resolve) => setTimeout(resolve, 200));
    status = claude.get("alice", login.id)?.status ?? status;
  }
  expect(status).toBe("done");
  const listed = await claude.list("alice");
  expect(
    listed.accounts.find((item) => item.id === account.id)?.connected,
  ).toBe(true);
}, 20_000);

test("signing in the same Claude account again keeps the first one and lists it once", async () => {
  const claude = accounts(withMode("callback"));
  const settle = async (loginId: string) => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const current = claude.get("alice", loginId);
      if (
        !current ||
        current.status === "done" ||
        current.status === "failed" ||
        Date.now() > deadline
      )
        return current;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };
  const first = await claude.add("alice", "Claude");
  await settle((await claude.login("alice", first.id)).id);
  const second = await claude.add("alice", "Claude 2");
  const again = await claude.login("alice", second.id);
  const settled = await settle(again.id);
  expect(settled?.status).toBe("done");
  expect(settled?.duplicateOf).toBe(first.id);
  const listed = await claude.list("alice");
  expect(listed.accounts.map((item) => item.id)).toEqual([first.id]);
  expect(listed.accounts[0]?.connected).toBe(true);
}, 40_000);

test("on macOS the CLI keeps the real HOME, for the Keychain, and the account apart by CLAUDE_CONFIG_DIR", async () => {
  const systemHome = mkdtempSync(join(base, "real-home-"));
  const claude = accounts(withMode("happy"), { systemHome });
  const account = await claude.add("alice", "Conta G");
  const login = await claude.login("alice", account.id);
  await claude.code("alice", login.id, "alice-code#state");
  await claude.wait("alice", login.id);
  const entries = readFileSync(calls, "utf8")
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as { argv: string[]; home: string; configDir: string },
    )
    .filter((entry) => entry.configDir === claude.dirs(account.id).auth);
  expect(entries.length).toBeGreaterThan(0);
  expect(entries.every((entry) => entry.home === systemHome)).toBe(true);
});

test("usage is read through Hermes inside the account's folders, and never as a token", async () => {
  // Signed in: the fixture helper answers the windows Hermes' reader would.
  const helper = join(fixture("usage"), "usage.ts");
  writeFileSync(
    helper,
    `process.stdout.write(JSON.stringify({ok:true,provider:"anthropic",plan:"max",source:"oauth_usage_api",windows:[{key:"session",usedPercent:9,resetAt:null,scope:"account"},{key:"week",usedPercent:29,resetAt:null,scope:"account"}],details:[]})+"\\n");\n`,
  );
  const home = mkdtempSync(join(base, "home-usage-"));
  const claude = accounts(withMode("happy"), { home, usageHelper: helper });
  const account = await claude.add("alice", "Conta Uso");
  const login = await claude.login("alice", account.id);
  await claude.code("alice", login.id, "alice-code#state");
  await claude.wait("alice", login.id);
  const usage = await claude.usage("alice", account.id);
  expect(usage.unavailableReason).toBeNull();
  expect(usage.plan).toBe("max");
  expect(
    usage.windows.map((window) => [window.key, window.usedPercent]),
  ).toEqual([
    ["session", 9],
    ["week", 29],
  ]);
  expect(JSON.stringify(usage)).not.toContain(FAKE_TOKEN);

  // Not signed in: there is nothing to read, and the screen is told why.
  const other = await claude.add("alice", "Sem login");
  const missing = await claude.usage("alice", other.id);
  // The closed vocabulary (#467): a file that was never written is a sign-in that never happened.
  expect(missing.unavailableReason).toBe("not_signed_in");
  expect(missing.needsReconnect).toBe(true);
  expect(missing.windows).toEqual([]);
});

test("with no executable the screen is told it is not installed, and nothing else happens", async () => {
  const claude = accounts("");
  const listed = await claude.list("alice");
  expect(listed.installed).toBe(false);
  const account = await claude.add("alice", "Sem binário");
  await expect(claude.login("alice", account.id)).rejects.toThrow(
    "claude_code_not_installed",
  );
  expect(account.connected).toBe(false);
});

/**
 * One person's Claude subscription is not another's (B4 — #7, the owner lock).
 *
 * The accounts file is shared by the whole installation, so ownership is the only thing between one
 * person's subscription and everybody else's. Every one of these fails with the code before the
 * lock: `list` returned `accounts.json` as it found it and every operation took an id at face value.
 */
test("one person cannot see, list or use another person's Claude account", async () => {
  const claude = accounts(withMode("happy"));
  const mine = await claude.add("alice", "Claude da Alice");
  const login = await claude.login("alice", mine.id);
  await claude.code("alice", login.id, "alice-code#state");
  expect((await claude.wait("alice", login.id))?.status).toBe("done");

  // Bob sees an empty list: Alice's account is not his to see.
  expect((await claude.list("bob")).accounts).toEqual([]);

  // And every operation answers like an account that does not exist: `account_not_found`.
  await expect(claude.login("bob", mine.id)).rejects.toThrow(
    "account_not_found",
  );
  await expect(claude.logout("bob", mine.id)).rejects.toThrow(
    "account_not_found",
  );
  expect(await claude.remove("bob", mine.id)).toBe(false);
  await expect(claude.usage("bob", mine.id)).rejects.toThrow(
    "account_not_found",
  );
  // A sign-in in progress is Alice's alone: Bob cannot read it or hand it a code.
  expect(await claude.get("bob", login.id)).toBeNull();
  expect(await claude.code("bob", login.id, "alice-code#state")).toMatchObject({
    accepted: false,
    error: "not_found",
  });
  expect(await claude.wait("bob", login.id)).toBeNull();
  expect(claude.cancel("bob", login.id)).toBe(false);

  // Alice is untouched.
  expect((await claude.list("alice")).accounts.map((a) => a.id)).toEqual([
    mine.id,
  ]);
  expect((await claude.list("alice")).accounts[0]?.connected).toBe(true);
  expect(await claude.remove("alice", mine.id)).toBe(true);
});

test("an account written before ownership existed is discarded, not handed to somebody", async () => {
  // A file from the first B4 build: no owner on the row.
  const legacy = join(base, "home-legacy");
  mkdirSync(join(legacy, "claude-code"), { recursive: true, mode: 0o700 });
  writeFileSync(
    join(legacy, "claude-code", "accounts.json"),
    JSON.stringify({
      version: 1,
      accounts: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          label: "Antiga",
          createdAt: "2026-11-14T00:00:00.000Z",
        },
      ],
    }),
    { mode: 0o600 },
  );
  const fresh = createClaudeCodeAccounts({
    home: legacy,
    executable: withMode("happy"),
    path: process.env.PATH,
  });
  // Nobody can claim it: the owner cannot be inferred, so it is dropped on read.
  expect((await fresh.list("alice")).accounts).toEqual([]);
  expect((await fresh.list("bob")).accounts).toEqual([]);
  // A new account writes the file back without the unattributable row.
  const added = await fresh.add("alice", "Nova");
  expect((await fresh.list("alice")).accounts.map((a) => a.id)).toEqual([
    added.id,
  ]);
  const written = JSON.parse(
    readFileSync(join(legacy, "claude-code", "accounts.json"), "utf8"),
  ) as { accounts: Array<{ id: string; ownerUserId?: string }> };
  expect(written.accounts.every((row) => row.ownerUserId === "alice")).toBe(
    true,
  );
});
