#!/usr/bin/env bun
import { readSync } from "node:fs";
/**
 * A fake of the official `antigravity` CLI, for the Antigravity Plan tests. Nothing here talks to
 * Google: it prints a sign-in page, reads the pasted code from stdin and writes a session file in
 * its own `--app-data-dir`, the way the real CLI keeps the login inside the account's folders.
 *
 * It also exposes the ACP shape used by the plugin tests: `initialize`, `session/new` (refused until
 * the account's own session file exists) and `session/prompt` (echoes the prompt). A test can then
 * assert that the server and the plugin run the account's own folder, never the machine's HOME.
 *
 *   FAKE_ANTIGRAVITY_MODE   happy (default) | hang-link | wrong-code | hang-after-code
 *   FAKE_ANTIGRAVITY_LINK   the page `acp --login` prints
 *   FAKE_ANTIGRAVITY_CALLS  a JSON-lines file every invocation appends {argv, home, app, gemini} to
 */
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

const args = process.argv.slice(2);
const mode = process.env.FAKE_ANTIGRAVITY_MODE?.trim() || "happy";
const link =
  process.env.FAKE_ANTIGRAVITY_LINK?.trim() ||
  "https://accounts.google.com/o/oauth2/auth?client_id=fake&state=fake-state";
const argValue = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? (args[index + 1] ?? "") : "";
};
const appArg = argValue("--app-data-dir");
const gemini = argValue("--gemini-dir");
const app = appArg
  ? isAbsolute(appArg)
    ? appArg
    : resolve(gemini || process.cwd(), appArg)
  : process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR?.trim() || "";
const calls = process.env.FAKE_ANTIGRAVITY_CALLS?.trim();
const session = app ? join(app, "fake-session.json") : "";
const TOKEN = "fake-antigravity-access-token";

if (calls) {
  await appendFile(
    calls,
    `${JSON.stringify({
      argv: args,
      home: process.env.HOME ?? null,
      app: app || null,
      gemini: gemini || null,
      geminiHome: process.env.GEMINI_HOME ?? null,
    })}\n`,
  );
}

async function signedIn(): Promise<boolean> {
  if (!session) return false;
  try {
    return (await readFile(session, "utf8")).includes(TOKEN);
  } catch {
    return false;
  }
}

async function signIn(): Promise<void> {
  if (!app) return;
  await mkdir(app, { recursive: true, mode: 0o700 });
  await writeFile(
    session,
    `${JSON.stringify({ accessToken: TOKEN, email: "antigravity@example.com" })}\n`,
    { mode: 0o600 },
  );
}

function readLine(): string {
  let buffer = "";
  const chunk = Buffer.alloc(4096);
  for (;;) {
    let bytes = 0;
    try {
      bytes = readSync(0, chunk, 0, chunk.length, null);
    } catch {
      break;
    }
    if (bytes <= 0) break;
    buffer += chunk.subarray(0, bytes).toString("utf8");
    if (buffer.includes("\n")) break;
  }
  return buffer.split("\n")[0]?.trim() ?? "";
}

if (args[0] === "--version" || args[0] === "-v") {
  process.stdout.write("1.5.24\n");
  process.exit(0);
}

if (args[0] === "acp" && args.includes("--login")) {
  if (mode === "hang-link") await new Promise(() => {});
  process.stdout.write(
    `Open this link in a browser to log in with Google:\n\n  ${link}\n\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\n`,
  );
  const code = readLine();
  if (!code) process.exit(1);
  if (mode === "hang-after-code") await new Promise(() => {});
  if (mode === "wrong-code" || code === "bad-code") {
    process.stderr.write("That code was refused.\n");
    process.exit(1);
  }
  await signIn();
  process.stdout.write("Signed in as antigravity@example.com.\n");
  process.exit(0);
}

if (args[0] === "usage") {
  if (!(await signedIn())) {
    process.stderr.write("authentication required\n");
    process.exit(1);
  }
  process.stdout.write(
    `${JSON.stringify({
      conversation_id: "",
      status: "SUCCESS",
      response:
        "Gemini Models\tWeekly Limit Remaining\t99%\t2026-12-11T18:08:19Z\n",
      duration_seconds: 0,
      num_turns: 0,
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        thinking_tokens: 0,
        cache_read_tokens: 0,
        total_tokens: 0,
      },
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: 0.9892,
                  reset_time: "2026-12-11T18:08:19Z",
                },
              ],
            },
          ],
        },
      },
    })}\n`,
  );
  process.exit(0);
}

if (args[0] === "acp") {
  // A tiny ACP server over stdio. One JSON-RPC message per line.
  let signed = await signedIn();
  const write = (message: unknown) =>
    process.stdout.write(`${JSON.stringify(message)}\n`);
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of Bun.stdin.stream()) {
    buffer += decoder.decode(chunk, { stream: true });
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline < 0) break;
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line.trim()) continue;
      const request = JSON.parse(line) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
      };
      if (request.method === "initialize")
        write({
          jsonrpc: "2.0",
          id: request.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true },
            authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
            agentInfo: { name: "antigravity", version: "1.5.24" },
          },
        });
      else if (request.method === "authenticate") {
        if (process.env.FAKE_ANTIGRAVITY_AUTH_MODE === "error") {
          write({
            jsonrpc: "2.0",
            id: request.id,
            error: { code: -32603, message: "Authentication failed" },
          });
          continue;
        }
        // The CLI opens Google through `open`, with a loopback callback. The product puts a
        // capture wrapper first in PATH; this fake exercises exactly that call.
        const url =
          "https://accounts.google.com/o/oauth2/auth?redirect_uri=http%3A%2F%2Flocalhost%3A5555%2Fauth%2Fcallback&state=fake";
        try {
          const opened = Bun.spawn(["open", url], {
            env: process.env,
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
          });
          await opened.exited;
        } catch {
          // The wrapper is optional in a test that only checks the error path.
        }
        if (process.env.FAKE_ANTIGRAVITY_AUTH_MODE !== "hang") {
          await Bun.sleep(50);
          await signIn();
          signed = true;
          write({
            jsonrpc: "2.0",
            id: request.id,
            result: {
              _meta: {
                antigravity: {
                  tier: { name: "Antigravity Starter Quota", id: "free-tier" },
                },
              },
            },
          });
        }
      } else if (request.method === "session/new") {
        if (!signed)
          write({
            jsonrpc: "2.0",
            id: request.id,
            error: { code: -32000, message: "Authentication required" },
          });
        else
          write({
            jsonrpc: "2.0",
            id: request.id,
            result: { sessionId: "fake-session", models: [] },
          });
      } else if (request.method === "session/prompt") {
        write({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "fake-session",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "resposta do plano" },
            },
          },
        });
        write({
          jsonrpc: "2.0",
          id: request.id,
          result: { stopReason: "end_turn" },
        });
      } else {
        write({
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32601, message: "method not found" },
        });
      }
    }
  }
  process.exit(0);
}

if (args[0] === "logout") {
  if (session) await rm(session, { force: true });
  process.stdout.write("Signed out.\n");
  process.exit(0);
}

process.stderr.write(`fake antigravity: unsupported ${args.join(" ")}\n`);
process.exit(2);
