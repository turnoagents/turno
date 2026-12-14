import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "bun";

const wrapper = join(import.meta.dir, "../gh-wrapper.sh");
const TOKEN = "fake-token-206";

/** A real gh stand-in that says whether the wrapper injected the token, never the token itself. */
function fakeGh(directory: string): string {
  const path = join(directory, "gh");
  writeFileSync(
    path,
    `#!/bin/sh
if [ "\${GH_TOKEN:-}" = "${TOKEN}" ]; then printf 'injected\\n'; else printf 'missing\\n'; fi
`,
  );
  chmodSync(path, 0o755);
  return path;
}

async function runWrapper(input: {
  directory: string;
  env: Record<string, string | undefined>;
}) {
  /*
   * Asynchronous on purpose: the fake token server lives in this test process. A spawnSync here
   * would block the event loop and the wrapper's curl would never get an answer.
   */
  const child = spawn({
    cmd: [wrapper],
    env: {
      ...process.env,
      GH_TOKEN: undefined,
      GITHUB_TOKEN: undefined,
      TURNO_GH_TOKEN_URL: undefined,
      TURNO_GH_TOKEN_FILE: undefined,
      TURNO_GH_NOT_CONNECTED_MESSAGE: undefined,
      TURNO_GH_SEPARATE_MESSAGE: undefined,
      TURNO_GH_REAL: fakeGh(input.directory),
      ...input.env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { status: await child.exited, stdout, stderr };
}

test("the wrapper asks the token endpoint with the run token, injects it and never prints it", async () => {
  const directory = mkdtempSync(join(tmpdir(), "gh-wrapper-"));
  const runTokenFile = join(directory, "run-token");
  writeFileSync(runTokenFile, "run-token-a\n");
  chmodSync(runTokenFile, 0o600);
  let authorization: string | null = null;
  let runHeader: string | null = null;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (request.method !== "POST")
        return new Response("Not Found", { status: 404 });
      authorization = request.headers.get("authorization");
      runHeader = request.headers.get("x-turno-run-token");
      return runHeader === "run-token-a"
        ? new Response(TOKEN)
        : new Response("This run is no longer active.", { status: 401 });
    },
  });
  try {
    const result = await runWrapper({
      directory,
      env: {
        TURNO_GH_TOKEN_URL: `http://127.0.0.1:${server.port}/token`,
        TURNO_RUN_TOKEN_FILE: runTokenFile,
      },
    });
    expect(authorization).toBeNull();
    expect(runHeader).toBe("run-token-a");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("injected");
    expect(`${result.stdout}${result.stderr}`).not.toContain(TOKEN);
  } finally {
    server.stop(true);
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the wrapper reads a 0600 file when there is no endpoint and never prints the token", async () => {
  const directory = mkdtempSync(join(tmpdir(), "gh-wrapper-file-"));
  try {
    const file = join(directory, "token");
    writeFileSync(file, `${TOKEN}\n`);
    chmodSync(file, 0o600);
    const result = await runWrapper({
      directory,
      env: { TURNO_GH_TOKEN_FILE: file },
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("injected");
    expect(`${result.stdout}${result.stderr}`).not.toContain(TOKEN);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("without GitHub the wrapper gives the person's sentence instead of gh auth login", async () => {
  const directory = mkdtempSync(join(tmpdir(), "gh-wrapper-no-github-"));
  try {
    const said =
      "O GitHub não está conectado no Turno. Conecte-o em Conexões para usar o gh e o git nesta pasta.";
    const result = await runWrapper({
      directory,
      env: { TURNO_GH_NOT_CONNECTED_MESSAGE: said },
    });
    expect(result.status).toBe(4);
    expect(result.stderr).toContain(said);
    expect(result.stdout).toBe("");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a command that also runs another network program is told to split itself", async () => {
  const directory = mkdtempSync(join(tmpdir(), "gh-wrapper-separate-"));
  try {
    const said =
      "Este comando também roda outro programa de rede, então o token do GitHub não foi fornecido. Rode o comando do GitHub sozinho.";
    const result = await runWrapper({
      directory,
      env: { TURNO_GH_SEPARATE_MESSAGE: said },
    });
    expect(result.status).toBe(4);
    expect(result.stderr).toContain(said);
    expect(result.stdout).toBe("");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a token the command already has wins over the not-connected sentence", async () => {
  const directory = mkdtempSync(join(tmpdir(), "gh-wrapper-explicit-"));
  try {
    const result = await runWrapper({
      directory,
      env: {
        GH_TOKEN: TOKEN,
        TURNO_GH_NOT_CONNECTED_MESSAGE: "not connected",
      },
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("injected");
    expect(result.stderr).not.toContain("not connected");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a refused endpoint is a failure, not a call with no token", async () => {
  const directory = mkdtempSync(join(tmpdir(), "gh-wrapper-refused-"));
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("This run is no longer active.", { status: 401 }),
  });
  try {
    const runTokenFile = join(directory, "run-token");
    writeFileSync(runTokenFile, "run-token-a\n");
    chmodSync(runTokenFile, 0o600);
    const result = await runWrapper({
      directory,
      env: {
        TURNO_GH_TOKEN_URL: `http://127.0.0.1:${server.port}/token`,
        TURNO_RUN_TOKEN_FILE: runTokenFile,
      },
    });
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("injected");
    expect(result.stderr).toContain("This run is no longer active.");
    expect(`${result.stdout}${result.stderr}`).not.toContain(TOKEN);
  } finally {
    server.stop(true);
    rmSync(directory, { recursive: true, force: true });
  }
});
