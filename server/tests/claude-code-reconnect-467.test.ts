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
import { createUsageCache } from "../src/model-accounts/usage-cache";

/**
 * #467: a reconnect never costs the login it replaces, and a sign-out is never undone.
 *
 * THE FAKE CLI BEHAVES AS THE REAL ONE WAS MEASURED (2.1.325, in a container, no account): `auth
 * login` opens the sign-in over a credential that is already there, and the file stays byte for byte
 * the same after a wrong code, a refused exchange, no network and a kill.
 */

const fake = join(import.meta.dir, "fixtures", "fake-claude.ts");
let base = "";
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "turno-claude-467-"));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

function script(body: string): string {
  const path = join(mkdtempSync(join(base, "cli-")), "claude");
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  chmodSync(path, 0o755);
  return path;
}

const fakeCli = (mode = "happy") =>
  script(`FAKE_CLAUDE_MODE=${mode} exec "${process.execPath}" "${fake}" "$@"`);

/** A CLI that cannot say who is signed in, and still knows how to sign out. */
const muteCli = () =>
  script(
    `[ "$2" = logout ] && { rm -f "$CLAUDE_CONFIG_DIR/.credentials.json"; exit 0; }
[ "$2" = status ] && exit 1
sleep 1`,
  );

type Options = Parameters<typeof createClaudeCodeAccounts>[0];

function accounts(executable: string, extra: Partial<Options> = {}) {
  return createClaudeCodeAccounts({
    home: mkdtempSync(join(base, "home-")),
    executable,
    path: process.env.PATH,
    ...extra,
  });
}

/** A usage reader that takes its time and answers an empty plan. */
function slowHelper(ms: number): Partial<Options> {
  const helper = join(mkdtempSync(join(base, "helper-")), "usage.ts");
  writeFileSync(
    helper,
    `await Bun.sleep(${ms}); process.stdout.write(JSON.stringify({ok:true,windows:[],details:[]})+"\\n");\n`,
  );
  return {
    usageHelper: helper,
    usageHelperArgs: [],
    python: process.execPath,
    hermesSource: "",
  };
}

type Claude = ReturnType<typeof createClaudeCodeAccounts>;

function credential(claude: Claude, id: string, accessToken: string): string {
  const { auth } = claude.dirs(id);
  mkdirSync(auth, { recursive: true, mode: 0o700 });
  const path = join(auth, ".credentials.json");
  writeFileSync(
    path,
    JSON.stringify({
      claudeAiOauth: {
        accessToken,
        refreshToken: accessToken ? "fake-refresh-token" : "",
        expiresAt: accessToken ? Date.now() + 3_600_000 : 0,
        scopes: ["user:inference"],
      },
    }),
    { mode: 0o600 },
  );
  return path;
}

const OLD = "fake-access-token-old";

async function until(what: () => boolean | Promise<boolean>): Promise<void> {
  for (let turn = 0; turn < 100; turn++) {
    if (await what()) return;
    await Bun.sleep(50);
  }
  throw new Error("it never happened");
}

test("signing out during a usage read does not bring the login back", async () => {
  const claude = accounts(fakeCli(), slowHelper(1_200));
  const account = await claude.add("o", "Claude");
  const path = credential(claude, account.id, OLD);
  const reading = claude.usage("o", account.id);
  await Bun.sleep(300);
  await claude.logout("o", account.id);
  await reading.catch(() => undefined);
  expect(existsSync(path)).toBe(false);
});

test("removing an account takes its login off the disk", async () => {
  const claude = accounts(fakeCli());
  const account = await claude.add("o", "Claude");
  const path = credential(claude, account.id, OLD);
  expect(await claude.remove("o", account.id)).toBe(true);
  expect(existsSync(path)).toBe(false);
});

test("a login the CLI says is not signed in opens the page", async () => {
  const claude = accounts(
    script(
      `[ "$2" = status ] && { printf '{"loggedIn":false}\\n'; exit 0; }
FAKE_CLAUDE_MODE=happy exec "${process.execPath}" "${fake}" "$@"`,
    ),
  );
  const account = await claude.add("o", "Claude");
  credential(claude, account.id, OLD);
  const login = await claude.login("o", account.id);
  expect(login.url).toStartWith("https://");
  claude.cancel("o", login.id);
});

test("a CLI that does not answer leaves a good login alone", async () => {
  const claude = accounts(muteCli());
  const account = await claude.add("o", "Claude");
  const path = credential(claude, account.id, OLD);
  const before = readFileSync(path, "utf8");
  const login = await claude.login("o", account.id);
  expect(login.error).toBe("cli_failed");
  expect(readFileSync(path, "utf8")).toBe(before);
}, 30_000);

test("while a reconnect is open and after it is cancelled, the old login is still in use", async () => {
  const claude = accounts(fakeCli(), slowHelper(0));
  const account = await claude.add("o", "Claude");
  const path = credential(claude, account.id, OLD);
  const before = readFileSync(path, "utf8");
  const login = await claude.login("o", account.id, { reconnect: true });
  expect(login.url).toStartWith("https://");
  expect(readFileSync(path, "utf8")).toBe(before);
  // The Bots and the rings on this account see no lost login while the page is open.
  const open = await claude.usage("o", account.id);
  expect(open.needsReconnect).toBe(false);
  claude.cancel("o", login.id);
  expect(readFileSync(path, "utf8")).toBe(before);
  const [row] = (await claude.list("o")).accounts;
  expect(row?.connected).toBe(true);
  expect(row?.reconnectReason).toBeNull();
});

test("a refused code leaves the old login as it was", async () => {
  const claude = accounts(fakeCli("wrong-code"));
  const account = await claude.add("o", "Claude");
  const path = credential(claude, account.id, OLD);
  const before = readFileSync(path, "utf8");
  const login = await claude.login("o", account.id, { reconnect: true });
  await claude.code("o", login.id, "mallory-0123456789abcdef#fake-state");
  await until(() => login.status === "failed");
  expect(readFileSync(path, "utf8")).toBe(before);
});

test("signing out right after cancelling a reconnect stays signed out", async () => {
  const claude = accounts(fakeCli());
  const account = await claude.add("o", "Claude");
  const path = credential(claude, account.id, OLD);
  const login = await claude.login("o", account.id, { reconnect: true });
  claude.cancel("o", login.id);
  await claude.logout("o", account.id);
  await Bun.sleep(400);
  expect(existsSync(path)).toBe(false);
});

test("after the sign-in, the usage does not repeat that the login is gone", async () => {
  let cache: ReturnType<
    typeof createUsageCache<Awaited<ReturnType<Claude["usage"]>>>
  >;
  const claude: Claude = accounts(fakeCli(), {
    ...slowHelper(0),
    onLoginChanged: (owner, id) => cache.forget(owner, id),
  });
  cache = createUsageCache((owner, id) => claude.usage(owner, id));
  const account = await claude.add("o", "Claude");
  credential(claude, account.id, "");
  await cache.load("o", account.id);
  expect(cache.held("o", account.id).usage?.unavailableReason).toBe(
    "credentials_empty",
  );
  const login = await claude.login("o", account.id, { reconnect: true });
  await claude.code("o", login.id, "alice-0123456789abcdef#fake-state");
  await until(() => login.status === "done");
  expect(cache.held("o", account.id).usage).toBeNull();
  await cache.load("o", account.id);
  expect(cache.held("o", account.id).usage?.needsReconnect).toBe(false);
});

test("a reading that started before the sign-in is not kept after it", async () => {
  let answer: (usage: { plan: null; windows: [] }) => void = () => undefined;
  const cache = createUsageCache(
    () =>
      new Promise<{ plan: null; windows: [] }>((resolve) => {
        answer = resolve;
      }),
  );
  const reading = cache.load("o", "a");
  cache.forget("o", "a");
  answer({ plan: null, windows: [] });
  await reading;
  expect(cache.held("o", "a").usage).toBeNull();
  expect(cache.refreshing("o", "a")).toBe(false);
});

test("an open sign-in does not hold the list, and the row keeps what it was", async () => {
  const claude = accounts(fakeCli());
  const account = await claude.add("o", "Claude");
  credential(claude, account.id, OLD);
  const login = await claude.login("o", account.id, { reconnect: true });
  const answer = await Promise.race([
    claude.list("o"),
    Bun.sleep(2_000).then(() => null),
  ]);
  claude.cancel("o", login.id);
  expect(answer?.accounts[0]?.connected).toBe(true);
});

/** Two rows that each know their e-mail and whose logins were emptied, as on the CEO's Mac. */
async function twoEmptied(claude: Claude) {
  const rows: Array<{ id: string; path: string }> = [];
  for (const name of ["ana", "bia"]) {
    const account = await claude.add("o", name);
    const login = await claude.login("o", account.id);
    await claude.code("o", login.id, `alice-0123456789:${name}#fake-state`);
    await until(() => login.status === "done");
    rows.push({ id: account.id, path: "" });
  }
  await claude.list("o");
  for (const row of rows) row.path = credential(claude, row.id, "");
  return rows;
}

test("a reconnect signed in as another account is refused, and no row is renamed or dropped", async () => {
  const claude = accounts(fakeCli());
  const [ana, bia] = await twoEmptied(claude);
  if (!ana || !bia) throw new Error("two rows");
  const wrong = await claude.login("o", ana.id, { reconnect: true });
  await claude.code("o", wrong.id, "alice-0123456789:bia#fake-state");
  await until(() => wrong.status === "failed");
  expect(wrong.error).toBe("wrong_account");
  // The other account's token is not left in this one's folder.
  expect(readFileSync(ana.path, "utf8")).not.toContain("fake-access-token");
  const right = await claude.login("o", bia.id, { reconnect: true });
  await claude.code("o", right.id, "alice-0123456789:bia#fake-state");
  await until(() => right.status === "done");
  const rows = (await claude.list("o")).accounts;
  expect(rows.map((row) => row.email).sort()).toEqual([
    "ana@example.com",
    "bia@example.com",
  ]);
  expect(rows.find((row) => row.id === ana.id)?.connected).toBe(false);
  expect(rows.find((row) => row.id === bia.id)?.connected).toBe(true);
}, 30_000);

test("a reconnect never drops the row, even when another one holds the same account", async () => {
  const claude = accounts(fakeCli());
  const [ana, bia] = await twoEmptied(claude);
  if (!ana || !bia) throw new Error("two rows");
  // Another row is already signed in as bia, left there by an older version.
  writeFileSync(
    ana.path,
    JSON.stringify({
      claudeAiOauth: {
        accessToken: "fake-access-token",
        refreshToken: "r",
        email: "bia@example.com",
      },
    }),
  );
  const login = await claude.login("o", bia.id, { reconnect: true });
  await claude.code("o", login.id, "alice-0123456789:bia#fake-state");
  await until(() => login.status === "done");
  expect((await claude.list("o")).accounts).toHaveLength(2);
}, 30_000);
