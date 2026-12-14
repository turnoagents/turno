import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * P1 — the command that runs `gh` cannot authenticate to the token endpoint.
 *
 * THE COMPUTER'S SHELL USES AN ALLOW LIST (`agent-computer/src/shell.ts`,
 * `environmentForCommand`): PATH, locale, terminal and proxy names, plus whatever
 * `COMPUTER_SHELL_ENV` names. `COMPUTER_TOKEN` is not among them. The server's
 * `computer_run_command` can add only `TURNO_RUN_TOKEN_FILE` and `TURNO_GH_TOKEN_URL`
 * (`agent-computer/src/request-validation.ts`, `parseExecEnv`).
 *
 * The wrapper (`agent-computer/gh-wrapper.sh`) therefore sends
 * `Authorization: Bearer ` — an empty token — and the route answers 401 before it ever
 * looks at the run token. Live proof on the VPS: a real `/exec` says
 * `COMPUTER_TOKEN=unset`; `gh --version` only "works" because `gh` does not validate
 * the (wrong) GH_TOKEN it received.
 *
 * THE FIX THIS PINS. The run token is the endpoint's only credential; the wrapper must
 * never need `COMPUTER_TOKEN`. The command's allow-listed environment is exactly the
 * shape of a real `/exec`, so a wrapper that works here works on the computer.
 */
const root = join(import.meta.dir, "..", "..");
const wrapper = join(root, "agent-computer", "gh-wrapper.sh");

let server: ReturnType<typeof Bun.serve> | undefined;
let dir: string | undefined;

afterEach(() => {
  server?.stop(true);
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

test("P1: the command that runs gh can authenticate to the token endpoint", async () => {
  let authorization: string | null | undefined;
  let runHeader: string | null = null;
  server = Bun.serve({
    port: 0,
    fetch(request) {
      if (request.method !== "POST")
        return new Response("Not Found", { status: 404 });
      authorization = request.headers.get("authorization");
      runHeader = request.headers.get("x-turno-run-token");
      return runHeader === "run-token-value"
        ? new Response("ghp_fake", {
            headers: { "content-type": "text/plain" },
          })
        : new Response("This run is no longer active.", { status: 401 });
    },
  });

  dir = mkdtempSync(join(tmpdir(), "adv234-command-env-"));
  const runTokenFile = join(dir, "run-token");
  writeFileSync(runTokenFile, "run-token-value", { mode: 0o600 });

  const child = Bun.spawn({
    cmd: [Bun.which("sh") ?? "/bin/sh", wrapper, "--version"],
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      TMPDIR: process.env.TMPDIR ?? "/tmp",
      TURNO_GH_TOKEN_URL: `http://127.0.0.1:${server.port}/internal/computer/github-token`,
      TURNO_RUN_TOKEN_FILE: runTokenFile,
      TURNO_GH_REAL: Bun.which("true") ?? "/usr/bin/true",
      // The command environment the computer really gives a command has no
      // COMPUTER_TOKEN: that is the hole.
      NO_PROXY: "127.0.0.1",
      no_proxy: "127.0.0.1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const exitCode = await child.exited;

  /*
   * The cast re-widens intentionally. TypeScript sees only the `null` initialiser and treats the
   * assignment inside `fetch` as invisible, so after the check below the variable would be
   * narrowed to `never`. At runtime the wrapper has answered by now; the check is the guard.
   */
  const header = runHeader as string | null;
  if (header === null)
    throw new Error("the wrapper did not reach the endpoint");
  expect(header).toBe("run-token-value");
  expect(authorization).toBeNull();
  expect(exitCode).toBe(0);
});
