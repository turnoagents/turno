/**
 * #392 & #103 — o script de instalação, sem instalar nada.
 *
 * O que ele faz de verdade é conferir os requisitos mínimos, chamar o `install-vps.sh` do próprio
 * repositório, enviar o progresso à conta, esperar o Turno responder, registrar com o claim e
 * gravar o token. Aqui o `curl`, o `docker`, o `systemctl` e o instalador são substitutos num
 * `PATH` temporário: nenhuma imagem é baixada, nenhum container sobe, e o que se prova é a ordem,
 * os requisitos, os argumentos que ele passa e o que ele nunca imprime.
 */
import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const script = join(root, "scripts/install-server.sh");

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeOsRelease(id: string, versionId: string): string {
  const dir = temp("turno-os-release-");
  const file = join(dir, "os-release");
  writeFileSync(file, `ID=${id}\nVERSION_ID="${versionId}"\n`);
  return file;
}

/**
 * Um `PATH` de mentira: `curl` responde por rota, `docker`/`systemctl` só dizem que existem, e o
 * `install-vps.sh` grava o `.env` como o de verdade, para o script ler `PUBLIC_URL` e `TURNO_IMAGE`.
 */
function fakePath(options: {
  testDir?: string;
  claimStatus: number;
  claimBody: string;
  publicUrl?: string;
}): { path: string; bin: string; envFile: string } {
  const bin = temp("turno-install-bin-");
  const dir = temp("turno-install-dir-");
  const envFile = join(dir, ".env");
  const publicUrl = options.publicUrl ?? "http://203.0.113.10:8080";
  const recordDir = options.testDir ?? "/nonexistent";

  const sh = (name: string, body: string) => {
    const file = join(bin, name);
    writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(file, 0o755);
  };

  // curl: a conta responde pelo claim e pelo progresso, o servidor responde /deployment.
  sh(
    "curl",
    `#!/usr/bin/env bash
set -euo pipefail
out=""; write=""; data=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -w) write="$2"; shift 2 ;;
    --data-binary) data="$2"; shift 2 ;;
    -H|--max-time|-X) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
case "$url" in
  */api/servers/claim/progress)
    file="\${data#@}"
    if [ -n "$file" ] && [ -f "$file" ] && [ -d '${recordDir}' ]; then
      cat "$file" >> '${recordDir}/progress.jsonl'
      printf '\\n' >> '${recordDir}/progress.jsonl'
      printf '%s\\n' "$url" >> '${recordDir}/progress.urls'
    fi
    [ -n "$out" ] && printf '{"ok":true}' > "$out"
    [ -n "$write" ] && printf '200'
    exit 0 ;;
  */api/servers/claim)
    file="\${data#@}"
    if [ -n "$file" ] && [ -f "$file" ] && [ -d '${recordDir}' ]; then
      cp "$file" '${recordDir}/sent.json' || true
      printf '%s\\n' "$url" > '${recordDir}/claim.url'
    fi
    [ -n "$out" ] && printf '%s' '${options.claimBody.replaceAll("'", "'\\''")}' > "$out"
    [ -n "$write" ] && printf '%s' '${options.claimStatus}'
    exit 0 ;;
  */api/v2/organizations/default/deployment)
    exit 0 ;;
  *) exit 0 ;;
esac`,
  );
  sh("docker", "exit 0");
  sh("systemctl", "exit 0");
  const realBash = Bun.which("bash");
  if (realBash) {
    writeFileSync(join(bin, "bash"), `#!/bin/sh\nexec '${realBash}' "$@"\n`);
    chmodSync(join(bin, "bash"), 0o755);
  }
  sh("id", `if [ "\${1:-}" = "-u" ]; then echo 0; else echo "uid=0(root)"; fi`);
  for (const tool of [
    "grep",
    "sed",
    "head",
    "tail",
    "awk",
    "hostname",
    "mktemp",
    "tr",
    "cat",
    "openssl",
    "chmod",
    "install",
    "dirname",
    "tar",
    "rm",
    "mv",
    "date",
    "sleep",
    "mkdir",
    "cp",
  ]) {
    const real = Bun.which(tool);
    if (!real) continue;
    writeFileSync(
      join(bin, tool),
      `#!/usr/bin/env bash\nexec '${real}' "$@"\n`,
    );
    chmodSync(join(bin, tool), 0o755);
  }
  sh(
    "hostname",
    `if [ "\${1:-}" = "-f" ]; then echo "vps-de-teste"; else echo "vps"; fi`,
  );

  // O instalador do repositório: grava o `.env` como o de verdade e não faz mais nada.
  writeFileSync(
    join(bin, "install-vps.sh"),
    `#!/usr/bin/env bash
set -euo pipefail
dir=""
image=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) dir="$2"; shift 2 ;;
    --image) image="$2"; shift 2 ;;
    *) shift ;;
  esac
done
mkdir -p "$dir"
printf 'PUBLIC_URL=%s\\nTURNO_IMAGE=%s\\n' '${publicUrl}' "$image" > "$dir/.env"
chmod 600 "$dir/.env"
`,
  );
  chmodSync(join(bin, "install-vps.sh"), 0o755);
  return { path: bin, bin, envFile };
}

/** O `bash` e as ferramentas de verdade, achados antes de o `PATH` de mentira entrar. */
const REAL_BASH = Bun.which("bash") ?? "/bin/bash";

function run(env: Record<string, string>, stdinText?: string) {
  const defaultOs = writeOsRelease("ubuntu", "24.04");
  const result = Bun.spawnSync([REAL_BASH, script], {
    env: {
      PATH: `${env.PATH ?? ""}:${process.env.PATH ?? ""}`,
      HOME: process.env.HOME ?? "/tmp",
      TURNO_OS_RELEASE_FILE: defaultOs,
      TURNO_CHECK_CPUS: "4",
      TURNO_CHECK_RAM_MB: "8192",
      TURNO_CHECK_DISK_GB: "80",
      TURNO_CHECK_PORTS_IN_USE: "",
      ...env,
    },
    stdin:
      stdinText !== undefined ? new TextEncoder().encode(stdinText) : undefined,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
  };
}

const CLAIM = "tc_9xQ2testeDoclaimXyz";

test("sem o claim, diz o que fazer e sai com 1 sem tocar em nada", () => {
  const { path } = fakePath({ claimStatus: 201, claimBody: "{}" });
  const result = run({ PATH: path }, "");
  const out = result.out + result.err;
  expect(result.code).toBe(1);
  expect(out).toContain("TURNO_CLAIM");
});

test("registra, grava o token em 0600 e nunca o imprime", () => {
  const fake = fakePath({
    claimStatus: 201,
    claimBody: `{"server":{"id":"srv_123","name":"vps-de-teste"},"token":"st_segredo_do_servidor"}`,
  });
  const dir = temp("turno-install-run-");
  const result = run({
    PATH: fake.path,
    TURNO_CLAIM: CLAIM,
    TURNO_DIR: dir,
    TURNO_IMAGE: "ghcr.io/turnoagents/turno-server:v1.0.1",
    TURNO_INSTALLER: join(fake.bin, "install-vps.sh"),
    TURNO_ACCOUNT_URL: "https://app.turnoagents.test",
    TURNO_BIN_DIR: join(dir, "bin"),
    TURNO_SYSTEMD_DIR: join(dir, "systemd"),
  });

  if (result.code !== 0) console.error("SAIDA:", result.out, result.err);
  expect(result.code).toBe(0);
  expect(result.out).not.toContain("st_segredo_do_servidor");
  expect(result.err).not.toContain("st_segredo_do_servidor");
  const tokenFile = join(dir, "server-token");
  expect(readFileSync(tokenFile, "utf8").trim()).toBe("st_segredo_do_servidor");
  expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
  const env = readFileSync(join(dir, ".env"), "utf8");
  expect(env).toContain("TURNO_SERVER_ID=srv_123");
  expect(env).not.toContain("st_segredo_do_servidor");
});

test("o claim reusado responde 410 com a frase que manda criar outro", () => {
  const fake = fakePath({
    claimStatus: 410,
    claimBody: `{"error":"claim_gone"}`,
  });
  const dir = temp("turno-install-run-");
  const result = run({
    PATH: fake.path,
    TURNO_CLAIM: CLAIM,
    TURNO_DIR: dir,
    TURNO_IMAGE: "ghcr.io/turnoagents/turno-server:v1.0.1",
    TURNO_INSTALLER: join(fake.bin, "install-vps.sh"),
    TURNO_BIN_DIR: join(dir, "bin"),
    TURNO_SYSTEMD_DIR: join(dir, "systemd"),
  });
  expect(result.code).not.toBe(0);
  expect(result.err).toContain("não vale mais");
  expect(existsSync(join(dir, "server-token"))).toBe(false);
});

test("o claim vai no corpo do pedido, nunca na linha de comando", () => {
  const sent = temp("turno-install-sent-");
  const fake = fakePath({
    claimStatus: 201,
    claimBody: `{"server":{"id":"srv_9"},"token":"st_x"}`,
    testDir: sent,
  });
  const dir = temp("turno-install-run-");
  run({
    PATH: fake.path,
    TURNO_CLAIM: CLAIM,
    TURNO_DIR: dir,
    TURNO_IMAGE: "ghcr.io/turnoagents/turno-server:v1.0.1",
    TURNO_INSTALLER: join(fake.bin, "install-vps.sh"),
    TURNO_TEST_DIR: sent,
    TURNO_BIN_DIR: join(dir, "bin"),
    TURNO_SYSTEMD_DIR: join(dir, "systemd"),
  });
  if (!existsSync(join(sent, "sent.json"))) console.error("SEM CORPO", sent);
  const body = existsSync(join(sent, "sent.json"))
    ? readFileSync(join(sent, "sent.json"), "utf8")
    : "";
  expect(body).toContain(CLAIM);
  expect(body).toContain('"kind":"other"');
});

test("a imagem publicada é a que o instalador recebe, e a versão vai ao registro", () => {
  const fake = fakePath({
    claimStatus: 201,
    claimBody: `{"server":{"id":"srv_2"},"token":"st_y"}`,
  });
  const dir = temp("turno-install-run-");
  const marker = temp("turno-install-marker-");
  writeFileSync(
    join(fake.bin, "install-vps.sh"),
    `#!/usr/bin/env bash
set -euo pipefail
dir=""; image=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) dir="$2"; shift 2 ;;
    --image) image="$2"; shift 2 ;;
    *) shift ;;
  esac
done
mkdir -p "$dir"
printf 'PUBLIC_URL=http://203.0.113.10:8080\\nTURNO_IMAGE=%s\\n' "$image" > "$dir/.env"
printf '%s' "$image" > "${"$"}{TURNO_MARKER}"
`,
  );
  chmodSync(join(fake.bin, "install-vps.sh"), 0o755);
  const result = run({
    PATH: fake.path,
    TURNO_CLAIM: CLAIM,
    TURNO_DIR: dir,
    TURNO_IMAGE: "ghcr.io/turnoagents/turno-server:v1.0.1",
    TURNO_INSTALLER: join(fake.bin, "install-vps.sh"),
    TURNO_MARKER: join(marker, "image"),
    TURNO_BIN_DIR: join(dir, "bin"),
    TURNO_SYSTEMD_DIR: join(dir, "systemd"),
  });
  if (result.code !== 0) console.error("SAIDA2:", result.out, result.err);
  expect(result.code).toBe(0);
  expect(readFileSync(join(marker, "image"), "utf8")).toBe(
    "ghcr.io/turnoagents/turno-server:v1.0.1",
  );
});

test("sem TURNO_IMAGE, a imagem é a tag beta, não a v1.0.1 que não sobe", () => {
  const fake = fakePath({
    claimStatus: 201,
    claimBody: `{"server":{"id":"srv_b"},"token":"st_b"}`,
  });
  const dir = temp("turno-install-run-");
  const marker = temp("turno-install-marker-");
  writeFileSync(
    join(fake.bin, "install-vps.sh"),
    `#!/usr/bin/env bash
set -euo pipefail
dir=""; image=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) dir="$2"; shift 2 ;;
    --image) image="$2"; shift 2 ;;
    *) shift ;;
  esac
done
mkdir -p "$dir"
printf 'PUBLIC_URL=http://203.0.113.10:8080\\nTURNO_IMAGE=%s\\n' "$image" > "$dir/.env"
printf '%s' "$image" > "$TURNO_MARKER"
`,
  );
  chmodSync(join(fake.bin, "install-vps.sh"), 0o755);
  const result = run({
    PATH: fake.path,
    TURNO_CLAIM: CLAIM,
    TURNO_DIR: dir,
    TURNO_INSTALLER: join(fake.bin, "install-vps.sh"),
    TURNO_BIN_DIR: join(dir, "bin"),
    TURNO_SYSTEMD_DIR: join(dir, "systemd"),
    TURNO_MARKER: join(marker, "image"),
  });
  if (result.code !== 0) console.error("SAIDA3:", result.out, result.err);
  expect(result.code).toBe(0);
  expect(readFileSync(join(marker, "image"), "utf8")).toBe(
    "ghcr.io/turnoagents/turno-server:beta",
  );
});

test("recusa baixar o instalador por http de um host público, antes de instalar", () => {
  const fake = fakePath({ claimStatus: 201, claimBody: "{}" });
  const dir = temp("turno-install-run-");
  const result = run({
    PATH: fake.path,
    TURNO_CLAIM: CLAIM,
    TURNO_DIR: dir,
    TURNO_INSTALLER: join(dir, "nao-existe", "install-vps.sh"),
    TURNO_REPO_TARBALL: "http://203.0.113.10/turno.tar.gz",
  });
  expect(result.code).toBe(1);
  expect(result.err).toContain("precisa ser https");
  expect(existsSync(join(dir, ".env"))).toBe(false);
});

test("recusa falar com a conta por http de um host público", () => {
  const fake = fakePath({ claimStatus: 201, claimBody: "{}" });
  const dir = temp("turno-install-run-");
  const result = run({
    PATH: fake.path,
    TURNO_CLAIM: CLAIM,
    TURNO_DIR: dir,
    TURNO_INSTALLER: join(fake.bin, "install-vps.sh"),
    TURNO_ACCOUNT_URL: "http://app.turnoagents.com",
    TURNO_BIN_DIR: join(dir, "bin"),
    TURNO_SYSTEMD_DIR: join(dir, "systemd"),
  });
  expect(result.code).toBe(1);
  expect(result.err).toContain("precisa ser https");
});

test("loopback continua aceito por http, para o teste e para a máquina da pessoa", () => {
  const fake = fakePath({
    claimStatus: 201,
    claimBody: `{"server":{"id":"srv_123","name":"vps-de-teste"},"token":"st_segredo_do_servidor"}`,
    publicUrl: "http://127.0.0.1:8080",
  });
  const dir = temp("turno-install-run-");
  const result = run({
    PATH: fake.path,
    TURNO_CLAIM: CLAIM,
    TURNO_DIR: dir,
    TURNO_INSTALLER: join(fake.bin, "install-vps.sh"),
    TURNO_ACCOUNT_URL: "http://127.0.0.1:3201",
    TURNO_BIN_DIR: join(dir, "bin"),
    TURNO_SYSTEMD_DIR: join(dir, "systemd"),
  });
  if (result.code !== 0)
    console.error("SAIDA-LOOPBACK:", result.out, result.err);
  expect(result.code).toBe(0);
});

test("lê TURNO_CLAIM e TURNO_ACCOUNT_URL do stdin e reporta as 3 etapas de progresso (#103)", () => {
  const record = temp("turno-install-progress-");
  const fake = fakePath({
    claimStatus: 201,
    claimBody: `{"server":{"id":"srv_p1","name":"vps"},"token":"st_tok_p1"}`,
    testDir: record,
  });
  const dir = temp("turno-install-run-");
  const result = run(
    {
      PATH: fake.path,
      TURNO_DIR: dir,
      TURNO_INSTALLER: join(fake.bin, "install-vps.sh"),
      TURNO_BIN_DIR: join(dir, "bin"),
      TURNO_SYSTEMD_DIR: join(dir, "systemd"),
    },
    `TURNO_CLAIM=${CLAIM}\nTURNO_ACCOUNT_URL=https://custom.turno.test\n`,
  );
  if (result.code !== 0) console.error("SAIDA-STDIN:", result.out, result.err);
  expect(result.code).toBe(0);
  expect(readFileSync(join(record, "claim.url"), "utf8").trim()).toBe(
    "https://custom.turno.test/api/servers/claim",
  );
  const events = readFileSync(join(record, "progress.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { state: string; step?: string });
  expect(events.map((e) => `${e.state}:${e.step}`)).toEqual([
    "installing:received",
    "installing:installing",
    "installing:linking",
  ]);
});

test("preflight falha antes do Docker se o sistema não for Ubuntu 22.04/24.04 e envia o motivo à conta (#103)", () => {
  const record = temp("turno-preflight-os-");
  const fake = fakePath({
    claimStatus: 201,
    claimBody: "{}",
    testDir: record,
  });
  const dir = temp("turno-install-run-");
  const result = run({
    PATH: fake.path,
    TURNO_CLAIM: CLAIM,
    TURNO_DIR: dir,
    TURNO_INSTALLER: join(fake.bin, "install-vps.sh"),
    TURNO_ACCOUNT_URL: "https://app.turnoagents.test",
    TURNO_OS_RELEASE_FILE: writeOsRelease("debian", "12"),
  });
  expect(result.code).toBe(1);
  expect(result.err).toContain("Ubuntu 22.04 ou 24.04");
  expect(existsSync(join(dir, ".env"))).toBe(false);
  const events = readFileSync(join(record, "progress.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as { state: string; code?: string; message?: string },
    );
  const last = events.at(-1);
  expect(last?.state).toBe("failed");
  expect(last?.code).toBe("unsupported_os");
  expect(last?.message).toContain("Ubuntu 22.04 ou 24.04");
});

test("preflight falha antes do Docker se faltar CPU, RAM, disco ou porta livre (#103)", () => {
  const cases: {
    name: string;
    env: Record<string, string>;
    expectedCode: string;
  }[] = [
    {
      name: "cpu",
      env: { TURNO_CHECK_CPUS: "1" },
      expectedCode: "insufficient_cpu",
    },
    {
      name: "ram",
      env: { TURNO_CHECK_RAM_MB: "2048" },
      expectedCode: "insufficient_ram",
    },
    {
      name: "disk",
      env: { TURNO_CHECK_DISK_GB: "20" },
      expectedCode: "insufficient_disk",
    },
    {
      name: "port 80/443",
      env: { TURNO_CHECK_PORTS_IN_USE: "443" },
      expectedCode: "port_in_use",
    },
    {
      name: "port 8080 with --no-domain",
      env: {
        TURNO_INSTALL_ARGS: "--no-domain",
        TURNO_CHECK_PORTS_IN_USE: "8080",
      },
      expectedCode: "port_in_use",
    },
  ];

  for (const item of cases) {
    const record = temp(`turno-preflight-${item.name.replace(/\W+/g, "-")}-`);
    const fake = fakePath({
      claimStatus: 201,
      claimBody: "{}",
      testDir: record,
    });
    const dir = temp("turno-install-run-");
    const result = run({
      PATH: fake.path,
      TURNO_CLAIM: CLAIM,
      TURNO_DIR: dir,
      TURNO_INSTALLER: join(fake.bin, "install-vps.sh"),
      TURNO_ACCOUNT_URL: "https://app.turnoagents.test",
      ...item.env,
    });
    expect(result.code).toBe(1);
    expect(existsSync(join(dir, ".env"))).toBe(false);
    const events = readFileSync(join(record, "progress.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { state: string; code?: string });
    expect(events.at(-1)?.state).toBe("failed");
    expect(events.at(-1)?.code).toBe(item.expectedCode);
  }
});

test("com --no-domain, portas 80 e 443 ocupadas não bloqueiam se 8080 estiver livre (#103)", () => {
  const fake = fakePath({
    claimStatus: 201,
    claimBody: `{"server":{"id":"srv_nodom","name":"vps"},"token":"st_nd"}`,
  });
  const dir = temp("turno-install-run-");
  const result = run({
    PATH: fake.path,
    TURNO_CLAIM: CLAIM,
    TURNO_DIR: dir,
    TURNO_INSTALLER: join(fake.bin, "install-vps.sh"),
    TURNO_ACCOUNT_URL: "https://app.turnoagents.test",
    TURNO_INSTALL_ARGS: "--no-domain",
    TURNO_CHECK_PORTS_IN_USE: "80,443",
    TURNO_BIN_DIR: join(dir, "bin"),
    TURNO_SYSTEMD_DIR: join(dir, "systemd"),
  });
  expect(result.code).toBe(0);
});
