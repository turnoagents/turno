import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as claudeCode from "../src/agents/claude-code";

/*
 * #669: a Claude login the provider will never renew again reads as `login_expired`.
 *
 * The usage helper is the only part of the product that sees the provider refuse a renewal: it
 * answers `login_expired` for HTTP 400 `invalid_grant` and nothing else (its own test proves the
 * classification). Everything else it answers is a failed read, and #467's rule stands: a network
 * blip must not send a person with a good login to replace it.
 */

let base = "";
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "turno-claude-669-"));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const ACCESS = "access-token-669";
const REFRESH = "refresh-token-669";

function folder(name: string): string {
  const path = join(base, name);
  mkdirSync(path, { recursive: true });
  return path;
}

/** A `claude` that answers `auth status --json` from a script, so a test can make it speak. */
function statusCli(answer: string): string {
  const wrapper = join(
    folder(`cli-${Math.random().toString(36).slice(2)}`),
    "claude",
  );
  writeFileSync(wrapper, `#!/bin/sh\nprintf '%s\\n' '${answer}'\n`, {
    mode: 0o755,
  });
  chmodSync(wrapper, 0o755);
  return wrapper;
}

/** What the CLI writes on a real sign-in, as far as this module ever looks at it. */
function writeCredential(
  claude: ReturnType<typeof claudeCode.createClaudeCodeAccounts>,
  id: string,
): void {
  const auth = claude.dirs(id).auth;
  mkdirSync(auth, { recursive: true, mode: 0o700 });
  const path = join(auth, ".credentials.json");
  writeFileSync(
    path,
    JSON.stringify({
      claudeAiOauth: {
        accessToken: ACCESS,
        refreshToken: REFRESH,
        expiresAt: Date.now() + 3_600_000,
        scopes: ["user:inference"],
      },
    }),
    { mode: 0o600 },
  );
  chmodSync(path, 0o600);
}

/** A Claude account with a good login on disk and a usage helper that answers `reason`. */
function withHelper(reason: string) {
  const helper = join(
    folder(`helper-${Math.random().toString(36).slice(2)}`),
    "usage.ts",
  );
  writeFileSync(
    helper,
    `process.stdout.write(JSON.stringify({ok:false,unavailableReason:${JSON.stringify(reason)}})+"\\n");\n`,
  );
  const honest = JSON.stringify({
    loggedIn: true,
    authMethod: "claude.ai",
    email: "ceo@example.com",
  });
  return claudeCode.createClaudeCodeAccounts({
    home: mkdtempSync(join(base, "home-")),
    executable: statusCli(honest),
    path: process.env.PATH,
    usageHelper: helper,
    usageHelperArgs: [],
    python: process.execPath,
    hermesSource: "",
  });
}

test("a refresh the provider refused for good is login_expired and asks for a sign-in", async () => {
  const claude = withHelper("login_expired");
  const account = await claude.add("owner-1", "Claude");
  writeCredential(claude, account.id);

  const usage = await claude.usage("owner-1", account.id);
  expect(usage.unavailableReason).toBe("login_expired");
  expect(usage.needsReconnect).toBe(true);
  // The screen draws Reconnect for exactly these codes.
  expect(claudeCode.asksForSignIn("login_expired")).toBe(true);
});

test("every other failed read stays read_failed and never asks for a sign-in", async () => {
  /*
   * #467's rule, kept: the helper says a login has to be made again only when it knows. A helper
   * that died, timed out or had no network sends the person to "try again", never to reconnect.
   */
  for (const reason of [
    "no_credentials_or_fetch_failed",
    "read_timeout",
    "invalid_request",
    "",
  ]) {
    const claude = withHelper(reason);
    const account = await claude.add("owner-1", "Claude");
    writeCredential(claude, account.id);

    const usage = await claude.usage("owner-1", account.id);
    expect(usage.unavailableReason).toBe("read_failed");
    expect(usage.needsReconnect).toBe(false);
    // The screen draws Reconnect for the sign-in codes only; a failed read is not one.
    expect(claudeCode.asksForSignIn("read_failed")).toBe(false);
  }
});
