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
import * as claudeCode from "../src/agents/claude-code";

/**
 * #467 (v2): the server keeps the platform's half of "a good login never turns into an empty one".
 *
 * WHAT HAPPENED, measured on the CEO's Mac (23/11 14:21:35.26-.43 UTC): the three accounts'
 * `.credentials.json` were rewritten with `accessToken: ""`, `refreshToken: ""` and an empty
 * `expiresAt`, in the same fraction of a second, while the server was still running and twelve
 * seconds before the update was asked for. The file's mtime is that second, and the server container
 * only started at 14:22:34 — so the writer ran in the beta.8 server that was already up.
 *
 * THE REVIEW PUT THREE THINGS RIGHT, and this file is the version after that:
 *   1. no copies on disk — a photo in memory for the length of one call, restored only if that call
 *      is what emptied the file, with an event recorded in lengths;
 *   2. the registry is written by one turn at a time, so three parallel status reads each keep their
 *      e-mail;
 *   3. codes, never sentences — the screen translates, in pt-BR and in English.
 */

const ACCESS = "fake-access-token-for-tests";
const REFRESH = "fake-refresh-token-for-tests";

let base = "";

function fixture(name: string): string {
  const folder = join(base, name);
  mkdirSync(folder, { recursive: true });
  return folder;
}

/** A `claude` that answers `auth status --json` from a script, so a test can make it lie. */
function statusCli(answer: string): string {
  const folder = fixture(`cli-${Math.random().toString(36).slice(2)}`);
  const wrapper = join(folder, "claude");
  writeFileSync(wrapper, `#!/bin/sh\nprintf '%s\\n' '${answer}'\n`, {
    mode: 0o755,
  });
  chmodSync(wrapper, 0o755);
  return wrapper;
}

function accounts(executable: string) {
  const home = mkdtempSync(join(base, "home-"));
  return {
    home,
    claude: claudeCode.createClaudeCodeAccounts({
      home,
      executable,
      path: process.env.PATH,
    }),
  };
}

/** What the CLI writes on a real sign-in, as far as this module ever looks at it. */
function writeCredential(
  claude: ReturnType<typeof claudeCode.createClaudeCodeAccounts>,
  id: string,
  value: unknown,
): string {
  const path = join(claude.dirs(id).auth, ".credentials.json");
  mkdirSync(claude.dirs(id).auth, { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}

const signedIn = () => ({
  claudeAiOauth: {
    accessToken: ACCESS,
    refreshToken: REFRESH,
    expiresAt: Date.now() + 3_600_000,
    scopes: ["user:inference"],
  },
});

/** The CEO's files, exactly: both tokens empty, the expiry zeroed, `scopes` kept. */
const emptied = () => ({
  claudeAiOauth: {
    accessToken: "",
    refreshToken: "",
    expiresAt: 0,
    scopes: ["user:inference"],
  },
});

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "openbot-claude-467b-"));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

test("a credential with no access token is not usable, whatever the CLI says", () => {
  const shape = claudeCode.credentialShape(
    JSON.stringify(emptied()),
    Date.now(),
  );
  expect(shape.present).toBe(true);
  expect(shape.accessTokenLength).toBe(0);
  expect(claudeCode.usableCredential(shape)).toBe(false);

  expect(
    claudeCode.usableCredential(
      claudeCode.credentialShape(JSON.stringify(signedIn()), Date.now()),
    ),
  ).toBe(true);
  // A missing or unreadable file is not a login either.
  expect(
    claudeCode.usableCredential(claudeCode.credentialShape("", Date.now())),
  ).toBe(false);
  expect(
    claudeCode.usableCredential(
      claudeCode.credentialShape("{ not json", Date.now()),
    ),
  ).toBe(false);
});

test("the reason is a code, and only the three sign-in codes ask for a login", () => {
  // The closed vocabulary the screen translates (#467 review, point 6).
  expect(claudeCode.asksForSignIn("not_signed_in")).toBe(true);
  expect(claudeCode.asksForSignIn("credentials_empty")).toBe(true);
  expect(claudeCode.asksForSignIn("token_refused")).toBe(true);
  // A failed READING is not a failed login: the screen says "try again", not "reconnect".
  expect(claudeCode.asksForSignIn("read_timeout")).toBe(false);
  expect(claudeCode.asksForSignIn("read_failed")).toBe(false);
  expect(claudeCode.asksForSignIn("not_read_yet")).toBe(false);
  expect(claudeCode.asksForSignIn(null)).toBe(false);
});

test("an emptied credential is reported as credentials_empty, never as connected", async () => {
  /*
   * THE CLI'S OWN ANSWER IS `loggedIn: true` (measured against 2.1.330 for exactly this file): it
   * reports the file, not a token. The platform must not pass that on as "connected".
   */
  const lying = JSON.stringify({
    loggedIn: true,
    authMethod: "claude.ai",
    email: "ceo@example.com",
  });
  const { claude } = accounts(statusCli(lying));
  const account = await claude.add("owner-1", "Claude");
  writeCredential(claude, account.id, emptied());

  const [listed] = (await claude.list("owner-1")).accounts;
  expect(listed?.connected).toBe(false);
  expect(listed?.needsReconnect).toBe(true);
  // A code, not a phrase: the screen owns the sentence, in the person's language.
  expect(listed?.reconnectReason).toBe("credentials_empty");
  // And the row still names itself: the last e-mail a real status read gave, never "Claude".
  expect(listed?.email).toBe("ceo@example.com");
});

test("a login that is still good is reported connected, and keeps its e-mail", async () => {
  const honest = JSON.stringify({
    loggedIn: true,
    authMethod: "claude.ai",
    email: "ceo@example.com",
  });
  const { claude } = accounts(statusCli(honest));
  const account = await claude.add("owner-1", "Claude");
  writeCredential(claude, account.id, signedIn());

  const [listed] = (await claude.list("owner-1")).accounts;
  expect(listed?.connected).toBe(true);
  expect(listed?.needsReconnect).toBe(false);
  expect(listed?.reconnectReason).toBeNull();
  expect(listed?.email).toBe("ceo@example.com");
});

test("three accounts read in parallel keep all three e-mails", async () => {
  /*
   * THE RACE THE REVIEW FOUND (#467 review, point 2). `list()` reads every account with
   * `Promise.all`; each answer carries an e-mail that has to be remembered in ONE `accounts.json`.
   * Three `read → modify → write` runs that interleave are three writes of three snapshots, and the
   * last one erases the other two. This asks for three at once and reads the file afterwards.
   */
  const honest = JSON.stringify({
    loggedIn: true,
    authMethod: "claude.ai",
    email: "ceo@example.com",
  });
  const { claude } = accounts(statusCli(honest));
  const made = [];
  for (const label of ["Um", "Dois", "Três"]) {
    const account = await claude.add("owner-1", label);
    writeCredential(claude, account.id, signedIn());
    made.push(account);
  }

  const listed = (await claude.list("owner-1")).accounts;
  expect(listed).toHaveLength(3);

  // The file itself is the proof: every account kept the e-mail its status read gave.
  const registry = JSON.parse(
    readFileSync(
      join(claude.dirs(made[0]!.id).auth, "..", "..", "accounts.json"),
      "utf8",
    ),
  ) as { accounts: Array<{ id: string; email?: string }> };
  for (const account of made) {
    const row = registry.accounts.find((item) => item.id === account.id);
    expect(row?.email).toBe("ceo@example.com");
  }
});

test("a credential emptied DURING a read is put back, and the event is recorded without values", async () => {
  /*
   * THE EXACT FIELD SHAPE. A helper that zeroes the file while it runs — what the pool writer did to
   * all three accounts — must not leave the person with a dead login, and this call is the only one
   * that could see the change. The photo goes back, the account still reads as connected, and the
   * log line carries lengths: never a token.
   */
  const honest = JSON.stringify({
    loggedIn: true,
    authMethod: "claude.ai",
    email: "ceo@example.com",
  });
  const helper = join(fixture("wrecker"), "usage.ts");
  writeFileSync(
    helper,
    [
      'import { readFileSync, writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      "const path = join(process.env.CLAUDE_CONFIG_DIR, '.credentials.json');",
      "const value = JSON.parse(readFileSync(path, 'utf8'));",
      "value.claudeAiOauth.accessToken = '';",
      "value.claudeAiOauth.refreshToken = '';",
      "value.claudeAiOauth.expiresAt = 0;",
      "writeFileSync(path, JSON.stringify(value));",
      'process.stdout.write(JSON.stringify({ok:true,provider:"anthropic",plan:"max",source:"oauth_usage_api",windows:[],details:[]})+"\\n");',
    ].join("\n"),
  );
  const home = mkdtempSync(join(base, "home-wreck-"));
  const claude = claudeCode.createClaudeCodeAccounts({
    home,
    executable: statusCli(honest),
    path: process.env.PATH,
    usageHelper: helper,
    usageHelperArgs: [],
    python: process.execPath,
    hermesSource: "",
  });
  const account = await claude.add("owner-1", "Claude");
  const path = writeCredential(claude, account.id, signedIn());

  const logged: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };
  let usage: Awaited<ReturnType<typeof claude.usage>>;
  try {
    usage = await claude.usage("owner-1", account.id);
  } finally {
    console.log = original;
  }

  // The call answered with the reading it got, and the login is whole again.
  expect(usage.unavailableReason).toBeNull();
  expect(usage.needsReconnect).toBe(false);
  const after = JSON.parse(readFileSync(path, "utf8")) as {
    claudeAiOauth: { accessToken: string; refreshToken: string };
  };
  expect(after.claudeAiOauth.accessToken).toBe(ACCESS);
  expect(after.claudeAiOauth.refreshToken).toBe(REFRESH);

  // The event is an act, not a value: which, when, and the lengths — no token anywhere.
  const event = logged
    .map((line) => {
      try {
        return JSON.parse(line) as Record<string, unknown>;
      } catch {
        return null;
      }
    })
    .find((entry) => entry?.type === "claude-credential-changed");
  expect(event).toBeDefined();
  expect(event?.event).toBe("emptied");
  expect(JSON.stringify(event)).not.toContain(ACCESS);
  expect(JSON.stringify(event)).not.toContain(REFRESH);
  const before = event?.before as { accessTokenLength: number } | undefined;
  const gone = event?.after as { accessTokenLength: number } | undefined;
  expect(before?.accessTokenLength).toBe(ACCESS.length);
  expect(gone?.accessTokenLength).toBe(0);
});

test("no copy of the credential is left on disk, before or after a sign-out", async () => {
  /*
   * THE REVIEW'S FIRST OBJECTION (#467 review, point 1). A copy beside the credential is a copy the
   * CLI's rotation leaves dead, a copy of the empty file that pushes the good ones out, and — after a
   * deliberate `auth logout` — a live token on disk that the person asked to be gone.
   */
  const honest = JSON.stringify({
    loggedIn: true,
    authMethod: "claude.ai",
    email: "ceo@example.com",
  });
  const helper = join(fixture("reader"), "usage.ts");
  writeFileSync(
    helper,
    'process.stdout.write(JSON.stringify({ok:true,provider:"anthropic",plan:"max",source:"oauth_usage_api",windows:[],details:[]})+"\\n");\n',
  );
  const home = mkdtempSync(join(base, "home-copy-"));
  const claude = claudeCode.createClaudeCodeAccounts({
    home,
    executable: statusCli(honest),
    path: process.env.PATH,
    usageHelper: helper,
    usageHelperArgs: [],
    python: process.execPath,
    hermesSource: "",
  });
  const account = await claude.add("owner-1", "Claude");
  writeCredential(claude, account.id, signedIn());

  for (let round = 0; round < 4; round += 1)
    await claude.usage("owner-1", account.id);
  await claude.list("owner-1");

  const auth = claude.dirs(account.id).auth;
  const files = (await import("node:fs")).readdirSync(auth);
  /*
   * ONLY the CLI's own file. A copy would be named `credentials.<stamp>.json`; the CLI's file is
   * `.credentials.json`, which is why this asks for a stamp rather than for the word.
   */
  expect(files.filter((name) => /^credentials\..+\.json$/.test(name))).toEqual(
    [],
  );
  expect(files).not.toContain("backups");
});

test("a second login for an emptied credential opens the sign-in instead of saying it is connected", async () => {
  /*
   * THE CEO'S DEAD BUTTON: "Esta conta já está conectada", with Add disabled, for an account that
   * needed reconnecting. `hasLogin` only proved the file existed. A file with no token can be
   * signed in again, so the CLI is asked for a fresh page.
   */
  const honest = JSON.stringify({ loggedIn: false, email: null });
  const { claude } = accounts(statusCli(honest));
  const account = await claude.add("owner-1", "Claude");
  writeCredential(claude, account.id, emptied());

  const login = await claude.login("owner-1", account.id);
  // Not `already-connected`: the CLI really started, which is what a reconnect needs.
  expect(login.url).not.toBe("already-connected");
  await claude.cancel("owner-1", login.id);
});

test("the CLI's credential file never reaches an answer, and the copy keeps no more than the login", async () => {
  const honest = JSON.stringify({
    loggedIn: true,
    authMethod: "claude.ai",
    email: "ceo@example.com",
  });
  const { claude } = accounts(statusCli(honest));
  const account = await claude.add("owner-1", "Claude");
  writeCredential(claude, account.id, signedIn());

  const listed = await claude.list("owner-1");
  expect(JSON.stringify(listed)).not.toContain(ACCESS);
  expect(JSON.stringify(listed)).not.toContain(REFRESH);
});

test("a helper that answers token_refused never asks for a sign-in", async () => {
  /*
   * THE READER CANNOT TELL A REFUSED TOKEN FROM A MINUTE WITHOUT NETWORK, so its word is a failed
   * read. Asking for a new login over it sends a person with a good one to replace it.
   */
  const honest = JSON.stringify({
    loggedIn: true,
    authMethod: "claude.ai",
    email: "ceo@example.com",
  });
  const helper = join(fixture("refuser"), "usage.ts");
  writeFileSync(
    helper,
    'process.stdout.write(JSON.stringify({ok:false,unavailableReason:"token_refused"})+"\\n");\n',
  );
  const home = mkdtempSync(join(base, "home-refused-"));
  const claude = claudeCode.createClaudeCodeAccounts({
    home,
    executable: statusCli(honest),
    path: process.env.PATH,
    usageHelper: helper,
    usageHelperArgs: [],
    python: process.execPath,
    hermesSource: "",
  });
  const account = await claude.add("owner-1", "Claude");
  writeCredential(claude, account.id, signedIn());

  const usage = await claude.usage("owner-1", account.id);
  expect(usage.unavailableReason).toBe("read_failed");
  expect(usage.needsReconnect).toBe(false);
});

test("a helper that fails for another reason is read_failed, and does not ask for a login", async () => {
  /*
   * A READING THAT FAILED IS NOT A LOGIN THAT FAILED. The account is fine; the screen says "tente de
   * novo", never "reconecte". This is the distinction the six-code vocabulary exists to make.
   */
  const honest = JSON.stringify({
    loggedIn: true,
    authMethod: "claude.ai",
    email: "ceo@example.com",
  });
  const helper = join(fixture("failing"), "usage.ts");
  writeFileSync(helper, "process.exit(1);\n");
  const home = mkdtempSync(join(base, "home-failed-"));
  const claude = claudeCode.createClaudeCodeAccounts({
    home,
    executable: statusCli(honest),
    path: process.env.PATH,
    usageHelper: helper,
    usageHelperArgs: [],
    python: process.execPath,
    hermesSource: "",
  });
  const account = await claude.add("owner-1", "Claude");
  writeCredential(claude, account.id, signedIn());

  const usage = await claude.usage("owner-1", account.id);
  expect(usage.unavailableReason).toBe("read_failed");
  expect(usage.needsReconnect).toBe(false);
});

test("taking an account off removes its credential folder, and never restores it", async () => {
  /*
   * #467 review v3, point 4. `remove` deleted the row and left the login on disk: a token for an
   * account the person took off the list, which a read in flight could even restore. The folder is
   * the account's own (CLAUDE_CONFIG_DIR and HOME), so it goes whole.
   */
  const honest = JSON.stringify({
    loggedIn: true,
    authMethod: "claude.ai",
    email: "ceo@example.com",
  });
  const { claude } = accounts(statusCli(honest));
  const account = await claude.add("owner-1", "Claude");
  const path = writeCredential(claude, account.id, signedIn());
  expect(existsSync(path)).toBe(true);

  expect(await claude.remove("owner-1", account.id)).toBe(true);
  expect(existsSync(path)).toBe(false);
  expect(existsSync(claude.dirs(account.id).auth)).toBe(false);
  expect((await claude.list("owner-1")).accounts).toEqual([]);
});

test("a read that fails for a reason the helper did not name is read_failed, not a sign-in", async () => {
  /*
   * #467 review v3, point 3. The old rule was a loose match on "credential", so a helper answer
   * without that word, or a network failure, could read as "sign in again". Only the helper's own
   * `token_refused` asks for a new login now; everything else is a failed read.
   */
  const honest = JSON.stringify({
    loggedIn: true,
    authMethod: "claude.ai",
    email: "ceo@example.com",
  });
  for (const reason of ["no_balance", "fetch_failed", "unavailable", ""]) {
    const helper = join(fixture(`r-${reason || "blank"}`), "usage.ts");
    writeFileSync(
      helper,
      `process.stdout.write(JSON.stringify({ok:false,unavailableReason:${JSON.stringify(reason)}})+"\\n");\n`,
    );
    const home = mkdtempSync(join(base, `h-${reason || "blank"}-`));
    const claude = claudeCode.createClaudeCodeAccounts({
      home,
      executable: statusCli(honest),
      path: process.env.PATH,
      usageHelper: helper,
      usageHelperArgs: [],
      python: process.execPath,
      hermesSource: "",
    });
    const account = await claude.add("owner-1", "Claude");
    writeCredential(claude, account.id, signedIn());
    const usage = await claude.usage("owner-1", account.id);
    expect(usage.unavailableReason).toBe("read_failed");
    expect(usage.needsReconnect).toBe(false);
  }
});

test("a sign-out that EMPTIES the file instead of deleting it is still a sign-out", async () => {
  /*
   * #467 review v3, point 1, the case the presence check alone does not cover. The CLI deletes the
   * file on `auth logout`, so "absent" is a sign-out — but a writer that empties it in place (the
   * pool writer this issue is about) leaves the file there with no tokens. Restoring the photo then
   * would sign the person back in. Only the generation tells the two apart.
   */
  const folder = fixture("emptying-cli");
  const cli = join(folder, "claude");
  writeFileSync(
    cli,
    [
      "#!/bin/sh",
      'if [ "$1" = auth ] && [ "$2" = logout ]; then',
      `  printf '%s' '{"claudeAiOauth":{"accessToken":"","refreshToken":"","expiresAt":0}}' > "$CLAUDE_CONFIG_DIR/.credentials.json"`,
      "  exit 0",
      "fi",
      'printf \'%s\\n\' \'{"loggedIn":true,"email":"ceo@example.com"}\'',
    ].join("\n"),
    { mode: 0o755 },
  );
  chmodSync(cli, 0o755);
  const helper = join(fixture("slow-helper"), "usage.ts");
  writeFileSync(
    helper,
    'await Bun.sleep(1200); process.stdout.write(JSON.stringify({ok:true,windows:[],details:[]})+"\\n");\n',
  );
  const home = mkdtempSync(join(base, "home-empty-"));
  const claude = claudeCode.createClaudeCodeAccounts({
    home,
    executable: cli,
    path: process.env.PATH,
    usageHelper: helper,
    usageHelperArgs: [],
    python: process.execPath,
    hermesSource: "",
  });
  const account = await claude.add("owner-1", "Claude");
  const path = writeCredential(claude, account.id, signedIn());

  const reading = claude.usage("owner-1", account.id);
  await Bun.sleep(300);
  await claude.logout("owner-1", account.id);
  await reading.catch(() => undefined);

  // The person signed out: the file has no token, and the photo did not put one back.
  const after = JSON.parse(readFileSync(path, "utf8")) as {
    claudeAiOauth: { accessToken: string };
  };
  expect(after.claudeAiOauth.accessToken).toBe("");
});
