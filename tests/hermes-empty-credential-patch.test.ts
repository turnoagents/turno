import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * #467 review v3, point 7: both halves of the guard, and the legitimate renewal that must still
 * commit.
 *
 * The patch lives in `server/scripts/hermes-patches/0003-refuse-empty-credential.patch` and is
 * applied to the vendored Hermes by `hermes-runtime-install.sh`. This applies it to a COPY of the
 * local runtime and runs the real module: an empty pair is refused, a renewal with no new refresh
 * token keeps the old one, and a normal rotation commits.
 */

const root = join(import.meta.dir, "..");
const patch = join(
  root,
  "server",
  "scripts",
  "hermes-patches",
  "0003-refuse-empty-credential.patch",
);

function runtime(): { source: string; python: string } | null {
  const source =
    process.env.HERMES_MODEL_ACCOUNTS_SOURCE?.trim() ||
    join(process.env.HOME ?? "", ".openbot", "hermes-runtime", "src");
  const python = process.env.HERMES_MODEL_ACCOUNTS_PYTHON?.trim();
  if (!python) return null;
  try {
    if (!readdirExists(source)) return null;
  } catch {
    return null;
  }
  return { source, python };
}

function readdirExists(path: string): boolean {
  return (
    spawnSync("test", ["-f", join(path, "agent", "anthropic_credentials.py")])
      .status === 0
  );
}

let sandbox = "";
beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), "turno-467-p7-"));
});
afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

test("an empty pair is refused; a renewal without a new refresh token keeps the old one", () => {
  const env = runtime();
  if (!env) return;
  const copied = join(sandbox, "src");
  const copy = spawnSync("cp", ["-R", env.source, copied]);
  expect(copy.status).toBe(0);
  const applied = spawnSync(
    "patch",
    ["-p1", "--batch", "--forward", "--silent", "-i", patch],
    { cwd: copied },
  );
  // A runtime that already carries the patch answers "previously applied"; both are fine.
  const carries =
    applied.status === 0 ||
    /previously applied|Reversed/i.test(`${applied.stdout}${applied.stderr}`);
  expect(carries).toBe(true);

  const home = join(sandbox, "home");
  const config = join(home, ".claude");
  const credential = join(config, ".credentials.json");
  mkdirSync(config, { recursive: true, mode: 0o700 });
  const good = () =>
    JSON.stringify({
      claudeAiOauth: {
        accessToken: "good-access",
        refreshToken: "good-refresh",
        expiresAt: Date.now() + 3_600_000,
        scopes: ["user:inference"],
      },
    });
  writeFileSync(credential, good(), { mode: 0o600 });

  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(copied)})
from agent import anthropic_credentials as ac
case = sys.argv[1]
try:
    if case == "empty":
        ac._write_claude_code_credentials("", "", 0, spent_refresh_token="good-refresh")
    elif case == "no-new-refresh":
        ac._write_claude_code_credentials("renewed-access", "", 9999999999999, spent_refresh_token="good-refresh")
    else:
        ac._write_claude_code_credentials("renewed-access", "renewed-refresh", 9999999999999, spent_refresh_token="good-refresh")
    print("WROTE")
except Exception as error:
    print("REFUSED", type(error).__name__)
`;
  const run = (which: string) => {
    writeFileSync(credential, good(), { mode: 0o600 });
    const result = spawnSync(env.python, ["-I", "-c", script, which], {
      env: {
        ...process.env,
        HOME: home,
        CLAUDE_CONFIG_DIR: config,
        HERMES_DISABLE_LAZY_INSTALLS: "1",
      },
      encoding: "utf8",
    });
    const out = `${result.stdout}${result.stderr}`;
    const read = JSON.parse(readFileSync(credential, "utf8")) as {
      claudeAiOauth: { accessToken: string; refreshToken: string };
    };
    return { out, oauth: read.claudeAiOauth };
  };

  const empty = run("empty");
  expect(empty.out).toContain("REFUSED");
  // The file kept its login.
  expect(empty.oauth.accessToken).toBe("good-access");
  expect(empty.oauth.refreshToken).toBe("good-refresh");

  const noNewRefresh = run("no-new-refresh");
  expect(noNewRefresh.out).toContain("WROTE");
  // New access token, and the refresh token that was already there — not a blank.
  expect(noNewRefresh.oauth.accessToken).toBe("renewed-access");
  expect(noNewRefresh.oauth.refreshToken).toBe("good-refresh");

  const normal = run("normal");
  expect(normal.out).toContain("WROTE");
  expect(normal.oauth.accessToken).toBe("renewed-access");
  expect(normal.oauth.refreshToken).toBe("renewed-refresh");
});
