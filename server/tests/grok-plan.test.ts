import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createGrokAccounts,
  deviceCode,
  identityOf,
  signInLink,
  weeklyUsageOf,
} from "../src/agents/grok-code";
import { locateGrok } from "../src/agents/grok-locate";

/*
 * The xAI Plan, driven end to end against a fake of the official `grok` CLI.
 *
 * What is under test is this module's own decisions — one login per credential home, what a failed
 * read is allowed to say, which account a sign-in belongs to — not the CLI's protocol. The fake is
 * `tests/fixtures/fake-grok.ts`; it prints a device page, writes a credential in GROK_HOME and
 * answers `x.ai/auth/info` and `x.ai/billing` over ACP.
 */

const fake = join(import.meta.dir, "fixtures", "fake-grok.ts");
const homes: string[] = [];

afterEach(async () => {
  for (const home of homes.splice(0))
    await rm(home, { recursive: true, force: true });
});

async function home(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "grok-plan-"));
  homes.push(path);
  return path;
}

/**
 * A wrapper that runs the fake with Bun, with the mode baked into the script.
 *
 * The module hands its child a deliberately narrow environment (no `XAI_API_KEY`, its own HOME), so
 * a test cannot inject `FAKE_GROK_MODE` from the outside — and it should not be able to: that is the
 * property under test. The wrapper carries it instead, the way an operator's own wrapper would.
 */
async function fakeCli(
  directory: string,
  settings: Record<string, string> = {},
): Promise<string> {
  const path = join(directory, "grok");
  const exports = Object.entries(settings)
    .map(([key, value]) => `export ${key}=${JSON.stringify(value)}`)
    .join("\n");
  await writeFile(
    path,
    `#!/bin/sh\n${exports}\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fake)} "$@"\n`,
    { mode: 0o755 },
  );
  return path;
}

async function accountsWith(
  mode: string,
  options: { email?: string; extra?: Record<string, string> } = {},
) {
  const directory = await home();
  /* One home per call: tests in a file run concurrently, and a shared accounts.json let two of
     them write over each other (the dedupe test saw a second entry appear). */
  const executable = await fakeCli(directory, {
    FAKE_GROK_MODE: mode,
    ...(options.email ? { FAKE_GROK_EMAIL: options.email } : {}),
    ...(options.extra ?? {}),
  });
  const accounts = createGrokAccounts({
    home: join(directory, "data"),
    executable,
    path: process.env.PATH,
    startupMs: 3_000,
    lifetimeMs: 20_000,
    acpMs: 8_000,
  });
  return { accounts, directory, env: process.env };
}

describe("locating the official CLI", () => {
  test("the image's own path is found first, before any home directory", () => {
    /*
     * In the product the server is a container and the binary the image verified is the one that
     * exists; a copy in a home directory is a development convenience.
     */
    const found = locateGrok(
      { PATH: "" },
      "/home/person",
      (path) =>
        path === "/opt/turno/grok/bin/grok" ||
        path === "/home/person/.grok/bin/grok",
    );
    expect(found).toBe("/opt/turno/grok/bin/grok");
  });

  test("the environment variable wins over everything else", () => {
    expect(
      locateGrok(
        { HERMES_GROK_EXECUTABLE: "/custom/grok", PATH: "/usr/bin" },
        "/home/person",
        () => true,
      ),
    ).toBe("/custom/grok");
  });
  test("the installer's own folder is found without any variable", () => {
    const found = locateGrok(
      { PATH: "" },
      "/home/person",
      (path) => path === "/home/person/.grok/bin/grok",
    );
    expect(found).toBe("/home/person/.grok/bin/grok");
  });
  test("then PATH, and nothing when there is none", () => {
    const byPath = locateGrok(
      { PATH: "/opt/bin:/usr/bin" },
      "/home/person",
      (path) => path === "/opt/bin/grok",
    );
    expect(byPath).toBe("/opt/bin/grok");
    expect(locateGrok({ PATH: "/nothing" }, "/home/person", () => false)).toBe(
      "",
    );
  });
});

describe("what the CLI's output is read for", () => {
  test("a link only on xAI's own host", () => {
    expect(
      signInLink(
        "open https://accounts.x.ai/oauth2/device?user_code=ABCD-1234 ok",
      ),
    ).toBe("https://accounts.x.ai/oauth2/device?user_code=ABCD-1234");
    expect(signInLink("open https://evil.example/device")).toBeNull();
    expect(signInLink("no link here")).toBeNull();
  });
  test("the short code the page asks for", () => {
    expect(deviceCode("enter the code:  ABCD-1234\n")).toBe("ABCD-1234");
    expect(deviceCode("nothing to type")).toBeNull();
  });
  test("identity keeps the e-mail and nothing else is invented", () => {
    expect(identityOf({ email: "a@b.test", teamId: null })).toEqual({
      email: "a@b.test",
    });
    expect(identityOf(null)).toEqual({ email: null });
    expect(identityOf({ teamId: "x" })).toEqual({ email: null });
  });
});

describe("the weekly ring", () => {
  test("one week window, from what the CLI reported", () => {
    const usage = weeklyUsageOf({
      config: {
        creditUsagePercent: 37.5,
        currentPeriod: {
          type: "USAGE_PERIOD_TYPE_WEEKLY",
          end: "2026-11-16T00:00:00Z",
        },
      },
      subscriptionTier: "SuperGrok",
    });
    expect(usage.plan).toBe("SuperGrok");
    expect(usage.unavailableReason).toBeNull();
    expect(usage.windows).toHaveLength(1);
    expect(usage.windows[0]?.key).toBe("week");
    expect(usage.windows[0]?.usedPercent).toBe(37.5);
    expect(usage.windows[0]?.resetAt).toBe("2026-11-16T00:00:00.000Z");
  });
  test("no percentage is an empty ring with a reason, never 0%", () => {
    const usage = weeklyUsageOf({
      config: { currentPeriod: null },
      subscriptionTier: "SuperGrok",
    });
    expect(usage.windows).toEqual([]);
    expect(usage.unavailableReason).toBe("no_usage_percent");
    // The plan is still reported: the account is known even when its usage is not.
    expect(usage.plan).toBe("SuperGrok");
  });
  test("a missing config is a reason, not a zero", () => {
    expect(weeklyUsageOf({}).windows).toEqual([]);
    expect(weeklyUsageOf({}).unavailableReason).toBe("no_billing_config");
    expect(weeklyUsageOf(null).unavailableReason).toBe("unavailable");
  });
});

describe("the account list and sign-in", () => {
  test("a missing CLI is reported as not installed, not as a broken account", async () => {
    const accounts = createGrokAccounts({
      home: await home(),
      executable: "",
    });
    const listed = await accounts.list("alice");
    expect(listed.installed).toBe(false);
    expect(listed.accounts).toEqual([]);
    await expect(accounts.login("alice", "not-an-id")).rejects.toThrow(
      "grok_not_installed",
    );
  });

  test("the device sign-in ends connected, with the e-mail the CLI reports", async () => {
    const { accounts } = await accountsWith("happy");
    const added = await accounts.add("alice", "Grok Pessoal");
    const login = await accounts.login("alice", added.id);
    expect(login.status).toBe("authorize");
    expect(login.url).toContain("accounts.x.ai");
    expect(login.userCode).toBe("FAKE-GROK-1234");
    const settled = await accounts.wait("alice", login.id);
    expect(settled?.status).toBe("done");
    expect(settled?.duplicateOf).toBeUndefined();
    const listed = await accounts.list("alice");
    expect(listed.accounts).toHaveLength(1);
    expect(listed.accounts[0]?.connected).toBe(true);
    expect(listed.accounts[0]?.email).toBe("grok@example.com");
    // `x.ai/billing` is kept out of `list()` (#757 / #436); plan comes from `usage()`.
    expect(listed.accounts[0]?.plan).toBeNull();
  });

  test("the same e-mail twice is one entry: the second is taken back out", async () => {
    const { accounts } = await accountsWith("happy", { email: "same@x.test" });
    const first = await accounts.add("alice", "Grok");
    const firstLogin = await accounts.login("alice", first.id);
    await accounts.wait("alice", firstLogin.id);

    const second = await accounts.add("alice", "Grok 2");
    const secondLogin = await accounts.login("alice", second.id);
    const settled = await accounts.wait("alice", secondLogin.id);
    expect(settled?.status).toBe("done");
    expect(settled?.duplicateOf).toBe(first.id);
    const listed = await accounts.list("alice");
    expect(listed.accounts).toHaveLength(1);
    expect(listed.accounts[0]?.id).toBe(first.id);
  });

  test("cancelling a sign-in stops it and leaves no account connected", async () => {
    const directory = await home();
    const { accounts } = await accountsWith("slow-approve", {
      // The fake only finishes when this file appears, so the test can cancel mid-flow.
      extra: { FAKE_GROK_APPROVE: join(directory, "never-approved") },
    });
    const added = await accounts.add("alice", "Grok");
    const login = await accounts.login("alice", added.id);
    expect(login.status).toBe("authorize");
    expect(accounts.cancel("alice", login.id)).toBe(true);
    expect(accounts.get("alice", login.id)?.status).toBe("cancelled");
    expect(await accounts.list("alice")).toMatchObject({
      accounts: [{ connected: false }],
    });
    // The credential never appears, because the sign-in never finished.
    expect(existsSync(join(accounts.dirs(added.id).auth, "auth.json"))).toBe(
      false,
    );
  });

  test("a CLI that never prints a page fails in bounded time", async () => {
    const directory = await home();
    const executable = await fakeCli(directory, {
      FAKE_GROK_MODE: "hang-link",
    });
    const accounts = createGrokAccounts({
      home: join(directory, "data"),
      executable,
      path: process.env.PATH,
      startupMs: 800,
      lifetimeMs: 20_000,
      acpMs: 8_000,
    });
    const added = await accounts.add("alice", "Grok");
    const login = await accounts.login("alice", added.id);
    expect(login.status).toBe("failed");
    expect(login.error).toBe("no_link");
  });

  test("a sign-in the person declined fails, and nothing is connected", async () => {
    const { accounts } = await accountsWith("refused");
    const added = await accounts.add("alice", "Grok");
    const login = await accounts.login("alice", added.id);
    const settled = await accounts.wait("alice", login.id);
    expect(settled?.status).toBe("failed");
    expect(settled?.error).toBe("cli_failed");
    expect((await accounts.list("alice")).accounts[0]?.connected).toBe(false);
  });

  test("another person's account is answered as one that does not exist", async () => {
    const { accounts } = await accountsWith("happy");
    const added = await accounts.add("alice", "Grok");
    expect(await accounts.list("bob")).toEqual({
      accounts: [],
      installed: true,
      executable: expect.any(String),
    });
    await expect(accounts.login("bob", added.id)).rejects.toThrow(
      "account_not_found",
    );
    await expect(accounts.usage("bob", added.id)).rejects.toThrow(
      "account_not_found",
    );
    expect(await accounts.remove("bob", added.id)).toBe(false);
    // And it is still Alice's.
    expect((await accounts.list("alice")).accounts).toHaveLength(1);
  });

  test("removing an account deletes its credential folder", async () => {
    const { accounts } = await accountsWith("happy");
    const added = await accounts.add("alice", "Grok");
    const login = await accounts.login("alice", added.id);
    await accounts.wait("alice", login.id);
    const { auth } = accounts.dirs(added.id);
    expect(existsSync(join(auth, "auth.json"))).toBe(true);
    expect(await accounts.remove("alice", added.id)).toBe(true);
    expect(existsSync(join(auth, "auth.json"))).toBe(false);
  });
});

describe("the weekly ring from the CLI over ACP", () => {
  test("a connected account reports one week window", async () => {
    const { accounts } = await accountsWith("happy");
    const added = await accounts.add("alice", "Grok");
    const login = await accounts.login("alice", added.id);
    await accounts.wait("alice", login.id);
    const usage = await accounts.usage("alice", added.id);
    expect(usage.unavailableReason).toBeNull();
    expect(usage.windows).toHaveLength(1);
    expect(usage.windows[0]).toMatchObject({
      key: "week",
      usedPercent: 37.5,
    });
    expect(usage.plan).toBe("SuperGrok");
  });

  test("an account that is not connected says so, without a ring", async () => {
    const { accounts } = await accountsWith("happy");
    const added = await accounts.add("alice", "Grok");
    const usage = await accounts.usage("alice", added.id);
    expect(usage.windows).toEqual([]);
    expect(usage.unavailableReason).toBe("not_connected");
  });

  test("a billing error is a reason, never a 0% ring", async () => {
    const { accounts } = await accountsWith("no-billing");
    const added = await accounts.add("alice", "Grok");
    const login = await accounts.login("alice", added.id);
    await accounts.wait("alice", login.id);
    const usage = await accounts.usage("alice", added.id);
    expect(usage.windows).toEqual([]);
    expect(usage.unavailableReason).toContain("Billing service error");
  });

  test("a billing answer without a percentage is an empty ring with a reason", async () => {
    const { accounts } = await accountsWith("unbilled");
    const added = await accounts.add("alice", "Grok");
    const login = await accounts.login("alice", added.id);
    await accounts.wait("alice", login.id);
    const usage = await accounts.usage("alice", added.id);
    expect(usage.windows).toEqual([]);
    expect(usage.unavailableReason).toBe("no_usage_percent");
  });
});

describe("what the child is allowed to see", () => {
  test("XAI_API_KEY is never handed to the CLI, and the credential stays in GROK_HOME", async () => {
    const directory = await home();
    const calls = join(directory, "calls.jsonl");
    const previousKey = process.env.XAI_API_KEY;
    process.env.XAI_API_KEY = "xai-should-never-reach-the-child";
    const { accounts } = await accountsWith("happy", {
      extra: { FAKE_GROK_CALLS: calls },
    });
    const added = await accounts.add("alice", "Grok");
    const login = await accounts.login("alice", added.id);
    await accounts.wait("alice", login.id);
    const { auth } = accounts.dirs(added.id);
    const raw = await readFile(join(auth, "auth.json"), "utf8");
    // The token is in the CLI's own folder, and never in the record of what it was given.
    expect(raw).toContain("fake-grok-access-token");
    const log = await readFile(calls, "utf8");
    expect(log).not.toContain("fake-grok-access-token");
    // The child ran inside the account's own credential home, never the person's `~/.grok`.
    expect(log).toContain(accounts.dirs(added.id).auth);
    /*
     * And it never saw the server's own `XAI_API_KEY`. The module is asked with a key in the
     * process environment on purpose: the point is that it does not pass it on.
     */
    expect(log).not.toContain('"sawApiKey":true');
    if (previousKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previousKey;
  });
});
