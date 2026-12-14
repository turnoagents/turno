#!/usr/bin/env bun
import { existsSync } from "node:fs";
/**
 * A fake of the official `grok` CLI's sign-in and identity surface, for the xAI Plan tests.
 *
 * Nothing here talks to xAI. It reproduces the two things the server drives:
 *
 *   grok login --device-auth   prints a device page and a code, waits for the browser to confirm,
 *                              and writes the credential in its own GROK_HOME (the real CLI's
 *                              `~/.grok/auth.json`).
 *   grok agent stdio           the ACP server. The server asks it for identity (`x.ai/auth/info`) and
 *                              usage (`x.ai/billing`) over JSON-RPC on stdin/stdout.
 *
 * Modes (`FAKE_GROK_MODE`):
 *   happy         device login completes; identity and weekly billing answer.
 *   hang-link     `login` starts and never prints a page (the screen must fail in bounded time).
 *   slow-approve  the page appears; approval needs `FAKE_GROK_APPROVE` to exist, so a test can
 *                 cancel mid-flow.
 *   refused       the CLI exits non-zero after the page (the person declined in the browser).
 *   never-logs-in the page appears and the CLI exits, but no credential is written.
 *   no-billing    identity answers and `x.ai/billing` returns an error, so the ring must be empty
 *                 rather than invented.
 *   unbilled      identity answers, `x.ai/billing` answers with a config that carries no percentage.
 *
 * `FAKE_GROK_EMAIL` is what identity reports; a code written `alice-<anything>` signs in as
 * alice@example.com instead, so two accounts can be two different xAI accounts.
 * `FAKE_GROK_CALLS` is a JSON-lines file every invocation appends `{argv, home, grokHome}` to, with
 * environment NAMES only, so a test can assert the credential never leaves the CLI's folder.
 */
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const mode = process.env.FAKE_GROK_MODE?.trim() || "happy";
const email = process.env.FAKE_GROK_EMAIL?.trim() || "grok@example.com";
const home = process.env.GROK_HOME?.trim() || "";
const credential = home ? join(home, "auth.json") : "";
const approve = process.env.FAKE_GROK_APPROVE?.trim() || "";
const devicePage = "https://accounts.x.ai/oauth2/device";

const argv = process.argv.slice(2);
const calls = process.env.FAKE_GROK_CALLS?.trim();
if (calls) {
  await appendFile(
    calls,
    `${JSON.stringify({
      argv,
      home: process.env.HOME ?? null,
      grokHome: home || null,
      // Whether the server's own key reached this child. It must never: the CLI would bill the
      // subscription's session token, but a lapsed session plus a key in the environment becomes
      // pay-per-token without anybody choosing that.
      sawApiKey: typeof process.env.XAI_API_KEY === "string",
    })}\n`,
  );
}

/** The credential as the real CLI writes it: a token and who it belongs to, mode 0600. */
async function signedIn(): Promise<{ email: string } | null> {
  if (!credential) return null;
  try {
    const value = JSON.parse(await readFile(credential, "utf8")) as {
      access_token?: unknown;
      email?: unknown;
    };
    if (typeof value.access_token !== "string" || !value.access_token)
      return null;
    return { email: typeof value.email === "string" ? value.email : email };
  } catch {
    return null;
  }
}

async function writeCredential(as: string): Promise<void> {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(
    credential,
    `${JSON.stringify({ access_token: "fake-grok-access-token", refresh_token: "fake-grok-refresh-token", email: as }, null, 2)}\n`,
    { mode: 0o600 },
  );
}

function waitFor(
  predicate: () => boolean,
  timeoutMs: number,
): Promise<boolean> {
  const start = Date.now();
  return new Promise((resolve) => {
    const tick = () => {
      if (predicate()) return resolve(true);
      if (Date.now() - start > timeoutMs) return resolve(false);
      setTimeout(tick, 50);
    };
    tick();
  });
}

if (argv[0] === "login") {
  if (mode === "hang-link") await new Promise(() => {});
  // The real device-code flow prints a page and a code, and polls until the browser confirms.
  const code = "FAKE-GROK-1234";
  process.stdout.write(
    `\nTo sign in, open ${devicePage} and enter the code:\n\n  ${code}\n\nWaiting for approval...\n`,
  );
  if (mode === "refused") {
    await new Promise((resolve) => setTimeout(resolve, 200));
    process.stderr.write("Sign-in was declined in the browser.\n");
    process.exit(1);
  }
  if (mode === "slow-approve") {
    const approved = approve
      ? await waitFor(() => existsSync(approve), 60_000)
      : false;
    if (!approved) process.exit(1);
  } else {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (mode === "never-logs-in") {
    process.stdout.write("Done.\n");
    process.exit(0);
  }
  // A device code the person typed in the browser belongs to the account they chose there; the fake
  // lets the test name it.
  const as = code.startsWith("alice-") ? "alice@example.com" : email;
  await writeCredential(as);
  process.stdout.write("Signed in.\n");
  process.exit(0);
}

if (argv[0] === "agent" && argv[1] === "stdio") {
  const who = await signedIn();
  let buffer = "";
  const decoder = new TextDecoder();

  const reply = (id: unknown, result: unknown) => {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
  };
  const fail = (id: unknown, message: string) => {
    process.stdout.write(
      `${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message } })}\n`,
    );
  };

  const stdin = Bun.stdin.stream().getReader();
  for (;;) {
    const { value, done } = await stdin.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    for (;;) {
      const at = buffer.indexOf("\n");
      if (at === -1) break;
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      let message: { id?: unknown; method?: unknown; params?: unknown };
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const method = typeof message.method === "string" ? message.method : "";
      const id = message.id ?? null;
      if (method === "initialize") {
        // `x.ai/*` is discovered here, which is what the real client does with this list.
        reply(id, {
          protocolVersion: 1,
          agentCapabilities: {},
          authMethods: who ? [] : [{ id: "cached_token", name: "Grok" }],
        });
        continue;
      }
      if (method === "x.ai/auth/info") {
        if (!who) {
          fail(id, "Authentication required to read the account.");
          continue;
        }
        reply(id, { methodId: "cached_token", email: who.email, teamId: null });
        continue;
      }
      if (method === "x.ai/billing") {
        if (!who) {
          fail(id, "Authentication required to fetch billing data.");
          continue;
        }
        if (mode === "no-billing") {
          fail(id, "Billing service error: HTTP 503");
          continue;
        }
        const config =
          mode === "unbilled"
            ? { currentPeriod: null }
            : {
                // What the CLI's own handler returns: used percent, and a weekly period.
                creditUsagePercent: 37.5,
                currentPeriod: {
                  type: "USAGE_PERIOD_TYPE_WEEKLY",
                  start: "2026-11-09T00:00:00Z",
                  end: "2026-11-16T00:00:00Z",
                },
              };
        reply(id, {
          config,
          onDemandEnabled: false,
          subscriptionTier: "SuperGrok",
        });
        continue;
      }
      if (method === "session/new") {
        reply(id, { sessionId: "fake-session" });
        continue;
      }
      // Anything else the client asks is answered as not implemented, never invented.
      fail(id, `fake grok: unsupported ${method}`);
    }
  }
  process.exit(0);
}

if (argv[0] === "logout") {
  if (credential) await rm(credential, { force: true });
  process.stdout.write("Signed out.\n");
  process.exit(0);
}

process.stderr.write(`fake grok: unsupported ${argv.join(" ")}\n`);
process.exit(2);
