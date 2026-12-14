import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createGithubTokenRoutes } from "../src/computer/github-token-routes";
import { createRunTokens } from "../src/computer/run-tokens";

/**
 * P1, end to end: a real computer `/exec` runs the real `gh-wrapper.sh`, which asks the real token
 * route. The token provider is fake; nothing reaches GitHub.
 *
 * WHAT THIS PROVES THAT A WRAPPER-ONLY TEST DOES NOT. The command's environment is built by the
 * computer's allow list, so this is the place where a missing `COMPUTER_TOKEN` would show up. The
 * wrapper must authenticate with the run token alone, and the command must not be able to see the
 * computer's master key.
 */

const root = join(import.meta.dir, "..", "..");
const wrapper = join(root, "agent-computer", "gh-wrapper.sh");

let computer: ReturnType<typeof Bun.spawn> | undefined;
let endpoint: ReturnType<typeof Bun.serve> | undefined;
let dir: string | undefined;

afterEach(async () => {
  computer?.kill();
  await computer?.exited.catch(() => undefined);
  computer = undefined;
  endpoint?.stop(true);
  endpoint = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

/**
 * The port the computer actually bound. It starts on port 0 and reports the real one on stdout, so
 * no probe closes a port and hands it to the child: that window was the flake.
 */
async function computerPort(
  stream: ReadableStream<Uint8Array> | undefined,
): Promise<number> {
  if (!stream) throw new Error("the computer has no stdout");
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += decoder.decode(value, { stream: true });
      const match =
        /agent-computer listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(seen);
      if (match) {
        // Keep draining so the pipe cannot fill while the test runs.
        void (async () => {
          try {
            while (!(await reader.read()).done) {}
          } catch {
            // the computer is gone
          }
        })();
        return Number(match[1]);
      }
    }
  } catch {
    // fall through to the error below
  }
  throw new Error(`the computer did not report its port: ${seen}`);
}

async function waitForHealth(port: number): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await Bun.sleep(100);
  }
  throw new Error("the computer did not become healthy");
}

test("the real /exec runs the wrapper, the wrapper uses the run token alone, and the command never sees COMPUTER_TOKEN", async () => {
  let alone = true;
  const runTokens = createRunTokens({ secret: "adv234-e2e-secret" });
  const app = new Hono().route(
    "/internal/computer",
    createGithubTokenRoutes({
      runTokens,
      tokenFor: async () => ({ accessToken: "ghp_fake_from_endpoint" }),
      sharedComputer: true,
      companyHasOnePerson: async () => alone,
    }),
  );
  endpoint = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => app.fetch(request),
  });

  dir = mkdtempSync(join(tmpdir(), "adv234-gh-e2e-"));
  const workspace = join(dir, "workspace");
  const profiles = join(dir, "profiles");
  const runTokenFile = join(dir, "run-token");
  const token = runTokens.issue({
    runId: "run-a",
    userId: "user-a",
    agentId: "bot-a",
  });
  writeFileSync(runTokenFile, token, { mode: 0o600 });

  const fakeGh = join(dir, "gh");
  writeFileSync(
    fakeGh,
    `#!/bin/sh
if [ "\${GH_TOKEN:-}" = "ghp_fake_from_endpoint" ]; then printf 'injected\\n'; else printf 'missing\\n'; exit 1; fi
`,
  );
  chmodSync(fakeGh, 0o755);

  const computerToken = "adv234-computer-token";
  const child = Bun.spawn({
    cmd: [process.execPath, join(root, "agent-computer", "src", "index.ts")],
    cwd: root,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: "0",
      COMPUTER_TOKEN: computerToken,
      WORKSPACE_DIR: workspace,
      PROFILES_DIR: profiles,
      COMPUTER_SHELL_ENV: "TURNO_GH_REAL",
      TURNO_GH_REAL: fakeGh,
      AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS: "true",
      NO_PROXY: "127.0.0.1,localhost,::1",
      no_proxy: "127.0.0.1,localhost,::1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  computer = child;
  const port = await computerPort(child.stdout);
  await waitForHealth(port);

  const exec = (body: Record<string, unknown>) =>
    fetch(`http://127.0.0.1:${port}/exec`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${computerToken}`,
        "content-type": "application/json",
        "x-openbot-bot-id": "bot-a",
      },
      body: JSON.stringify(body),
    });

  // The command environment is the computer's allow list; the master key must not be in it.
  const envResponse = await exec({
    command: "env",
    env: {},
  });
  const envBody = (await envResponse.json()) as { stdout?: string };
  expect(envBody.stdout).not.toContain("COMPUTER_TOKEN=");
  expect(envBody.stdout).not.toContain(computerToken);

  const tokenFileEnv = {
    TURNO_RUN_TOKEN_FILE: runTokenFile,
    TURNO_GH_TOKEN_URL: `http://127.0.0.1:${endpoint.port}/internal/computer/github-token`,
  };
  const onePerson = await exec({
    command: `sh ${wrapper} --version`,
    env: tokenFileEnv,
  });
  const onePersonBody = (await onePerson.json()) as {
    exitCode?: number;
    stdout?: string;
    stderr?: string;
  };
  expect(onePersonBody.exitCode).toBe(0);
  expect(onePersonBody.stdout).toContain("injected");
  expect(`${onePersonBody.stdout}${onePersonBody.stderr}`).not.toContain(
    "ghp_fake_from_endpoint",
  );

  // The company grows while the run is still active: the same file and run token now get 409.
  alone = false;
  const twoPeople = await exec({
    command: `sh ${wrapper} --version`,
    env: tokenFileEnv,
  });
  const twoPeopleBody = (await twoPeople.json()) as {
    exitCode?: number;
    stdout?: string;
    stderr?: string;
  };
  const twoPeopleText = `${twoPeopleBody.stdout}${twoPeopleBody.stderr}`;
  expect(twoPeopleBody.exitCode).not.toBe(0);
  expect(twoPeopleText).toContain("computador compartilhado");
  expect(twoPeopleText).not.toContain("injected");
}, 60_000);
