#!/usr/bin/env bun
/**
 * A fake of the official `claude` CLI's auth surface, for the Claude Plan tests. Nothing here talks
 * to Anthropic: it prints a sign-in page, reads the pasted code from stdin and writes a credential
 * file in its own CLAUDE_CONFIG_DIR, the way the real CLI does.
 *
 *   FAKE_CLAUDE_MODE   happy (default) | hang-link | hang-after-code | wrong-code | never-logs-in |
 *                      callback (signs in by the browser, says so, and keeps waiting for a code)
 *                      | logout-fails
 *   FAKE_CLAUDE_LINK   the page `auth login` prints (default: a claude.ai authorization page)
 *   FAKE_CLAUDE_EMAIL  what `auth status --json` reports once signed in; a code written
 *                      `<code>:<name>#<state>` signs in as <name>@example.com instead, so two accounts
 *                      can be two different Claude accounts
 *   FAKE_CLAUDE_CALLS  a JSON-lines file every invocation appends its {argv, env} to
 *
 * Credential: `<CLAUDE_CONFIG_DIR>/.credentials.json`, mode 0600, with a fake token that the tests
 * assert never leaves the CLI's folder.
 */
import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const mode = process.env.FAKE_CLAUDE_MODE?.trim() || "happy";
const link =
  process.env.FAKE_CLAUDE_LINK?.trim() ||
  "https://claude.ai/oauth/authorize?code=true&client_id=fake&state=fake-state";
const email = process.env.FAKE_CLAUDE_EMAIL?.trim() || "claude@example.com";
const configDir = process.env.CLAUDE_CONFIG_DIR?.trim() || "";
const credential = configDir ? join(configDir, ".credentials.json") : "";

const argv = process.argv.slice(2);
const calls = process.env.FAKE_CLAUDE_CALLS?.trim();
if (calls) {
  await appendFile(
    calls,
    `${JSON.stringify({
      argv,
      // Only the names of the environment: a test asserts the token never appears in a log.
      home: process.env.HOME ?? null,
      configDir: configDir || null,
    })}\n`,
  );
}

let signedInAs = email;

async function signedIn(): Promise<boolean> {
  if (!credential) return false;
  try {
    const text = await import("node:fs/promises").then((fs) =>
      fs.readFile(credential, "utf8"),
    );
    signedInAs =
      (JSON.parse(text) as { claudeAiOauth?: { email?: string } }).claudeAiOauth
        ?.email ?? email;
    return text.includes("fake-access-token");
  } catch {
    return false;
  }
}

async function signIn(code: string): Promise<boolean> {
  if (!credential) return false;
  const name = code.split("#")[0]?.split(":")[1]?.trim();
  const named = name ? `${name}@example.com` : null;
  // What Anthropic's page shows is `<code>#<state>`; the CLI accepts either part alone.
  if (mode === "wrong-code" && !code.startsWith("alice-")) return false;
  if (mode === "never-logs-in") return false;
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  await writeFile(
    credential,
    `${JSON.stringify(
      {
        claudeAiOauth: {
          accessToken: "fake-access-token",
          refreshToken: "fake-refresh-token",
          scopes: ["user:inference"],
          email: named || email,
        },
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
  return true;
}

function status(loggedIn: boolean): string {
  return JSON.stringify({
    loggedIn,
    authMethod: loggedIn ? "claude.ai" : null,
    email: loggedIn ? signedInAs : null,
    organization: loggedIn ? "Fake Org" : null,
    subscriptionType: loggedIn ? "max" : null,
  });
}

if (argv[0] === "auth" && argv[1] === "status") {
  process.stdout.write(`${status(await signedIn())}\n`);
  process.exit(0);
}

if (argv[0] === "auth" && argv[1] === "login") {
  if (mode === "hang-link") {
    // A CLI that starts and never prints a page: the screen must fail in bounded time.
    await new Promise(() => {});
  }
  process.stdout.write(
    `\nAuthorize Claude Code with your Claude subscription.\n\n  ${link}\n\nPaste the code: `,
  );
  if (mode === "callback") {
    // The real CLI with its local callback: the browser finishes the sign-in, it says so, and it
    // still sits at the paste prompt, never exiting on its own.
    await new Promise((resolve) => setTimeout(resolve, 200));
    await signIn("alice-callback");
    process.stdout.write("\nLogin successful.\n");
    await new Promise(() => {});
  }
  // Read fd 0 directly: a piped stdin is not `Bun.stdin`, and the real CLI reads its pipe the same
  // way. One line, which is all the real one takes.
  const read = (await import("node:fs")).readSync;
  let buffer = "";
  const chunk = Buffer.alloc(4096);
  for (;;) {
    let bytes = 0;
    try {
      bytes = read(0, chunk, 0, chunk.length, null);
    } catch {
      break;
    }
    if (bytes <= 0) break;
    buffer += chunk.subarray(0, bytes).toString("utf8");
    if (buffer.includes("\n")) break;
  }
  const code = buffer.split("\n")[0]?.trim() ?? "";
  if (!code) process.exit(1);
  if (mode === "hang-after-code") await new Promise(() => {});
  if (await signIn(code)) {
    process.stdout.write("Signed in.\n");
    process.exit(0);
  }
  process.stderr.write("That code was refused.\n");
  process.exit(1);
}

if (argv[0] === "auth" && argv[1] === "logout") {
  if (mode === "logout-fails") process.exit(1);
  if (credential) await rm(credential, { force: true });
  process.stdout.write("Signed out.\n");
  process.exit(0);
}

process.stderr.write(`fake claude: unsupported ${argv.join(" ")}\n`);
process.exit(2);
