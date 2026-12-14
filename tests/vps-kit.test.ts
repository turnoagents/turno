/**
 * The VPS kit: the .env the installer writes and the limits it starts the container with.
 *
 * WHY A TEST AT ALL. Two failures here are invisible until a real VPS is behind a real domain:
 * a sign-in refused with "Invalid origin" because TRUSTED_ORIGINS was never written, and the kernel
 * killing the container — and the database inside it — because nothing set a memory ceiling and the
 * browser opened until there was no memory left. Both were found in the release rehearsal, on a
 * machine that never got as far as a login.
 *
 * The .env comes from the installer's own script, run with the same variables the installer resolves,
 * so this checks what is written and not a copy of the list.
 */

import { Database as SqliteDatabase } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const root = join(import.meta.dir, "..");

function runEnv(overrides: Record<string, string> = {}): string {
  const environment: Record<string, string> = {
    PUBLIC_URL: "https://turno.exemplo.com",
    MODE: "domain",
    DOMAIN: "turno.exemplo.com",
    ALT_DOMAIN: "",
    EMAIL: "admin@exemplo.com",
    IMAGE: "turno:local",
    HTTP_PORT: "80",
    HTTPS_PORT: "443",
    BETTER_AUTH_SECRET: "segredo-de-teste",
    KEY_ENCRYPTION_KEY: "chave-de-teste",
    WORKER_SHARED_SECRET: "worker-de-teste",
    HERMES_API_KEY: "hermes-de-teste",
    MANAGED_AGENT_TOKEN: "token-de-teste",
    ...overrides,
  };
  return execFileSync("bash", [join(root, "scripts", "vps-env.sh")], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", ...environment },
    // O padrão de 5 s estoura numa máquina carregada, e o script é rápido: o tempo é do sistema.
    timeout: 120_000,
  });
}

function writeEnv(
  overrides: Record<string, string> = {},
): Record<string, string> {
  const pairs: Record<string, string> = {};
  for (const line of runEnv(overrides).split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const equals = trimmed.indexOf("=");
    if (equals === -1) continue;
    pairs[trimmed.slice(0, equals)] = trimmed.slice(equals + 1);
  }
  return pairs;
}

describe("vps-env.sh heredoc", () => {
  /*
   * A backtick in a heredoc comment is a command substitution, not prose. On a machine with the
   * Hermes CLI the banner went into the .env and docker refused the file. A fake hermes first in
   * PATH makes that failure visible without needing the real CLI.
   */
  test("does not execute a backtick in a heredoc comment", () => {
    const dir = mkdtempSync(join(tmpdir(), "vps-hermes-"));
    const fake = join(dir, "hermes");
    writeFileSync(fake, "#!/bin/sh\necho HERMES-EXECUTED\n");
    chmodSync(fake, 0o755);
    const output = runEnv({
      PATH: `${dir}:${process.env.PATH ?? ""}`,
    });
    expect(output).not.toContain("HERMES-EXECUTED");
    for (const line of output.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      expect(
        trimmed.startsWith("#") || /^[A-Z_][A-Z0-9_]*=/.test(trimmed),
      ).toBe(true);
    }
  });
});

describe("the VPS installer's .env", () => {
  /*
   * THE LOGIN IS REFUSED WITHOUT THIS. The auth layer's allowlist defaults to three loopback
   * addresses; behind Caddy the browser's origin is the public URL, and every sign-in failed with
   * "Invalid origin" while the app itself loaded.
   */
  test("names the public origin as trusted, so a login on the domain is not refused", () => {
    const env = writeEnv();
    expect(env.TRUSTED_ORIGINS).toBe("https://turno.exemplo.com");
    expect(env.OPENBOT_APP_URL).toBe("https://turno.exemplo.com");
    expect(env.BETTER_AUTH_URL).toBe("https://turno.exemplo.com");
  });

  test("a plain HTTP install trusts its own address, not the domain's", () => {
    const env = writeEnv({
      MODE: "http",
      PUBLIC_URL: "http://localhost:8080",
      DOMAIN: "",
      HTTP_PORT: "8080",
    });
    expect(env.TRUSTED_ORIGINS).toBe("http://localhost:8080");
  });

  test("carries the memory ceiling the compose file reads", () => {
    expect(writeEnv().TURNO_MEMORY_LIMIT).toBe("3584m");
    expect(writeEnv({ TURNO_MEMORY_LIMIT: "6g" }).TURNO_MEMORY_LIMIT).toBe(
      "6g",
    );
  });

  test("keeps the secrets it was given and writes nothing else in their place", () => {
    const env = writeEnv();
    expect(env.BETTER_AUTH_SECRET).toBe("segredo-de-teste");
    expect(env.KEY_ENCRYPTION_KEY).toBe("chave-de-teste");
  });

  /*
   * THE CLAUDE AND GROK PLAN ROUTES ARE MOUNTED ONLY WHEN THIS HOME EXISTS. Without it the screen
   * says "O Claude ainda não está pronto neste Turno" although the binary and its hash are in the
   * image. The home is a subdirectory, never /opt/data itself: the volume root is root-owned and
   * the API runs as apiuser, so a home at the root would 502 on the first Add account.
   */
  test("enables the Claude and Grok plan routes with a profiles home and an MCP token", () => {
    const env = writeEnv();
    expect(env.HERMES_PROFILES_HOME).toBe("/opt/data/profiles");
    expect(env.HERMES_MCP_TOKEN).toBe("token-de-teste");
    expect(env.HERMES_BASE_URL).toBeUndefined();
    expect(env.HERMES_BRIDGE_HOST).toBeUndefined();
    expect(env.HERMES_INSTALLATION).toBeUndefined();
  });

  /*
   * The old address must keep working while the new one settles, or the CEO is locked out in the
   * middle of the change. The public URL stays the primary; the alternative is trusted for login.
   */
  test("trusts the old name too while it still serves the app", () => {
    const env = writeEnv({ ALT_DOMAIN: "old.exemplo.com" });
    expect(env.TRUSTED_ORIGINS).toBe(
      "https://turno.exemplo.com,https://old.exemplo.com",
    );
    expect(env.TURNO_ALT_DOMAIN).toBe("old.exemplo.com");
  });

  test("keeps the staged import bundle on the persistent data volume", () => {
    expect(writeEnv().TURNO_IMPORT_STAGING_DIR).toBe("/opt/data/imports");
  });

  /*
   * The image's `gh` wrapper asks the API for the person's TurnoGit token; on the VPS the computer
   * and the API are the same container, so the loopback is the direct path. A missing value is not
   * fatal — the server falls back to the public URL — but then every `gh` leaves through Caddy.
   */
  test("points the computer's gh at the server's own loopback token route", () => {
    expect(writeEnv().TURNO_GH_TOKEN_URL).toBe(
      "http://127.0.0.1:3001/internal/computer/github-token",
    );
  });
});

describe("the VPS installer on a fresh Ubuntu", () => {
  const installer = () =>
    readFileSync(join(root, "scripts", "install-vps.sh"), "utf8");

  /*
   * ONE COMPUTER FOR EVERYBODY, ACKNOWLEDGED (#406 S-01). The single container has no per-person
   * computer, so an agent of one person can read what another's wrote. The flag is the
   * acknowledgement the team edition will require (#405), and it belongs in the file rather than in
   * a comment.
   */
  test("acknowledges the shared agent computer, and says what it costs", () => {
    expect(writeEnv().ALLOW_SHARED_COMPUTER).toBe("1");
    const script = installer();
    // Both languages, because the person installing may read either.
    expect(script).toContain(
      "Este servidor usa um computador de agente compartilhado",
    );
    expect(script).toContain(
      "Antes de convidar outras pessoas, ative um computador por pessoa.",
    );
    expect(script).toContain("one shared agent computer");
    expect(script).toContain("turn on a computer per person");
  });

  describe("the Caddyfile it writes", () => {
    const write = (overrides: Record<string, string> = {}) =>
      execFileSync("bash", [join(root, "scripts", "vps-caddyfile.sh")], {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH ?? "",
          MODE: "domain",
          DOMAIN: "159-69-3-21.sslip.io",
          ALT_DOMAIN: "",
          EMAIL: "admin@exemplo.com",
          ...overrides,
        },
      });

    test("serves the domain through Caddy's automatic TLS", () => {
      const text = write();
      expect(text).toContain("159-69-3-21.sslip.io {");
      expect(text).toContain("reverse_proxy turno:3001");
      expect(text).toContain("email admin@exemplo.com");
    });

    /*
     * THE DEFAULT ADMIN ADDRESS ENDS IN .local. Let's Encrypt refuses it as an ACME contact
     * ("contact email has invalid domain"), and the certificate then never issues. Without the
     * contact the CA still issues; it only cannot warn about expiry.
     */
    test("does not send a .local admin address to the CA", () => {
      const text = write({ EMAIL: "nexus@turno.local" });
      expect(text).not.toContain("email ");
      expect(text).toContain("159-69-3-21.sslip.io {");
    });

    test("serves plain HTTP on :80 when there is no domain", () => {
      const text = write({ MODE: "http", DOMAIN: "" });
      expect(text).toContain(":80 {");
      expect(text).not.toContain("email ");
    });

    /*
     * THE SECURITY HEADERS (#406 S-02). Production answered none of them: no HSTS, no CSP, no
     * `nosniff`, no referrer policy. HSTS only on the TLS site, because over plain HTTP a browser
     * ignores it and emitting it there pins a scheme the person did not ask for.
     */
    test("carries the security headers, and HSTS only over TLS", () => {
      const tls = write();
      expect(tls).toContain(
        'Strict-Transport-Security "max-age=31536000; includeSubDomains"',
      );
      expect(tls).toContain('X-Content-Type-Options "nosniff"');
      expect(tls).toContain(
        'Referrer-Policy "strict-origin-when-cross-origin"',
      );
      expect(tls).toContain("Permissions-Policy");
      expect(tls).toContain(
        "Content-Security-Policy \"frame-ancestors 'none'\"",
      );
      // A blocking CSP first would break a screen; the report-only one is what ships.
      expect(tls).toContain("Content-Security-Policy-Report-Only");
      expect(tls).toContain("default-src 'self'");

      const plain = write({ MODE: "http", DOMAIN: "" });
      expect(plain).not.toContain("Strict-Transport-Security");
      expect(plain).toContain('X-Content-Type-Options "nosniff"');
    });

    test("keeps the old name on the same TLS site while the change settles", () => {
      const text = write({
        DOMAIN: "app.turnoagents.com",
        ALT_DOMAIN: "159-69-3-21.sslip.io",
      });
      expect(text).toContain("app.turnoagents.com, 159-69-3-21.sslip.io {");
      expect(text).toContain("reverse_proxy turno:3001");
    });

    /*
     * THE TOKEN ROUTE IS INTERNAL. `/internal/computer/github-token` answers the run token only,
     * and it must not be reachable from the internet. Caddy answers 404 for the whole `/internal/*`
     * prefix on every site it generates — the primary domain, the alternate name and plain HTTP.
     * Without these lines the route is public and the test below fails.
     */
    test("answers /internal/* with 404 on every site, with and without the alternate name", () => {
      const sites = [
        write(),
        write({ ALT_DOMAIN: "old.exemplo.com" }),
        write({ MODE: "http", DOMAIN: "" }),
      ];
      for (const text of sites) {
        expect(text).toContain("@internal path /internal/*");
        expect(text).toContain("respond @internal 404");
        expect(text.indexOf("respond @internal 404")).toBeLessThan(
          text.indexOf("reverse_proxy turno:3001"),
        );
      }
    });

    test("the installer writes the Caddyfile from this template", () => {
      expect(installer()).toContain("vps-caddyfile.sh");
    });

    /*
     * A MOUNTED FILE IS INVISIBLE TO COMPOSE. Without this the old process keeps serving the old
     * Caddyfile and a switch from HTTP to HTTPS never takes effect, even though the file is right.
     */
    test("recreates Caddy so a rewritten Caddyfile is the one serving", () => {
      expect(installer()).toContain("--force-recreate caddy");
    });
  });
  const executable = (path: string, body: string) => {
    writeFileSync(
      path,
      `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`,
      "utf8",
    );
    chmodSync(path, 0o755);
  };

  test("installs buildx even when Docker was already there, and fails loudly if it cannot", () => {
    const text = installer();
    expect(text).toContain("ensure_buildx");
    expect(text).toContain("docker buildx version");
    expect(text).toContain("docker-buildx-plugin");
    expect(text).toContain("docker-buildx");
    expect(text).toContain("docker buildx não respondeu");
  });

  test("reloads the .env it just wrote, so a mode or port change reaches compose", () => {
    const text = installer();
    const written = text.indexOf('chmod 600 "$DIR/.env"');
    expect(written).toBeGreaterThan(-1);
    expect(text.slice(written)).toContain('. "$DIR/.env"');
  });

  test("uses the address a person reaches for a no-domain install, never localhost", () => {
    const text = installer();
    const address = readFileSync(
      join(root, "scripts", "vps-address.sh"),
      "utf8",
    );
    expect(text).toContain("vps-address.sh");
    expect(text).toContain("resolve_address");
    expect(address).toContain("--public-url");
    expect(address).toContain("api.ipify.org");
    expect(address).toContain("hostname -I");
    expect(address).toContain('PUBLIC_URL="http://$host');
    expect(text).not.toContain('PUBLIC_URL="http://localhost');
  });

  /*
   * THE ADDRESS BRANCH RUNS FOR REAL HERE. The installer asks api.ipify.org once when it has to
   * discover the address; an explicit --public-url must not ask it at all. Stubbing curl is what
   * makes the difference observable instead of a reading of the source.
   */
  test("an explicit --public-url never asks the lookup service", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "turno-address-"));
    const marker = join(sandbox, "curl-called");
    const script = `
set -euo pipefail
ARG_PUBLIC_URL='http://203.0.113.10:8080'
MODE=http
DOMAIN=
HTTP_PORT=8080
MARKER=${JSON.stringify(marker)}
curl() { printf called > "$MARKER"; return 1; }
. ${JSON.stringify(join(root, "scripts", "vps-address.sh"))}
resolve_address
printf '%s\\n%s\\n' "$PUBLIC_URL" "$ADDRESS"
`;
    const output = execFileSync("bash", ["-c", script], { encoding: "utf8" });
    expect(output.trim()).toBe(
      "http://203.0.113.10:8080\nhttp://203.0.113.10:8080",
    );
    expect(existsSync(marker)).toBe(false);
  });

  test("without --public-url, it asks the lookup service for the address", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "turno-address-"));
    const marker = join(sandbox, "curl-called");
    const script = `
set -euo pipefail
ARG_PUBLIC_URL=
MODE=http
DOMAIN=
HTTP_PORT=8080
MARKER=${JSON.stringify(marker)}
curl() { printf called > "$MARKER"; printf '%s' 198.51.100.7; }
. ${JSON.stringify(join(root, "scripts", "vps-address.sh"))}
resolve_address
printf '%s\\n%s\\n' "$PUBLIC_URL" "$ADDRESS"
`;
    const output = execFileSync("bash", ["-c", script], { encoding: "utf8" });
    expect(output.trim()).toBe(
      "http://198.51.100.7:8080\nhttp://198.51.100.7:8080",
    );
    expect(existsSync(marker)).toBe(true);
  });

  test("installs the cron helper, which writes the two jobs the container cannot run", () => {
    const install = installer();
    expect(install).toContain(
      'install -m 0755 "$REPO_ROOT/scripts/vps-cron.sh" "$DIR/vps-cron.sh"',
    );
    expect(install).toContain('"$DIR/vps-cron.sh" "$DIR"');

    const helper = readFileSync(join(root, "scripts", "vps-cron.sh"), "utf8");
    expect(helper).toContain("CRON_DIR:-/etc/cron.d");
    expect(helper).toContain("fire-routines.ts");
    expect(helper).toContain("cull-staged-attachments.ts");
    expect(helper).toContain("turno-routines.log");
    // `docker compose exec` does not inherit the s6 environment; the cron reads the installed
    // database password and worker secret from the container's own environment files.
    expect(helper).toContain("/run/s6/container_environment/DATABASE_URL");
    expect(helper).toContain(
      "/run/s6/container_environment/WORKER_SHARED_SECRET",
    );
  });

  /*
   * THE PATH THAT WAS MISSING. A server installed before the cron existed only ever runs
   * vps-update.sh; if the update leaves the host without the jobs, routines stay silent for the
   * life of that server. This runs the real updater over a fake Docker and a temporary cron
   * directory, so the file being written is the proof.
   */
  test("an update installs the cron jobs, so a server that only updates gets them", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "turno-update-"));
    const dir = join(sandbox, "turno");
    const bin = join(sandbox, "bin");
    const cronDir = join(sandbox, "cron.d");
    const logDir = join(sandbox, "log");
    mkdirSync(dir, { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(dir, ".env"), "TURNO_IMAGE=turno:test\n", "utf8");
    copyFileSync(
      join(root, "scripts", "vps-cron.sh"),
      join(dir, "vps-cron.sh"),
    );
    chmodSync(join(dir, "vps-cron.sh"), 0o755);
    executable(
      join(bin, "docker"),
      `case "$1" in
  compose)
    shift
    while [ $# -gt 0 ]; do
      case "$1" in
        ps) printf 'cid\\n'; exit 0 ;;
        pull|up|logs) exit 0 ;;
      esac
      shift
    done
    exit 0 ;;
  inspect) printf 'healthy\\n' ;;
  tag) exit 1 ;;
  *) exit 0 ;;
esac`,
    );
    executable(join(bin, "crontab"), "exit 0");
    // A VPS boots systemd; the helper then calls systemctl instead of starting cron itself.
    executable(join(bin, "ps"), "printf 'systemd\\n'");
    executable(join(bin, "systemctl"), "exit 0");

    execFileSync(
      "bash",
      [join(root, "scripts", "vps-update.sh"), "--no-backup"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          TURNO_DIR: dir,
          CRON_DIR: cronDir,
          LOG_DIR: logDir,
        },
      },
    );

    const cron = readFileSync(join(cronDir, "turno"), "utf8");
    expect(cron).toContain("fire-routines.ts");
    expect(cron).toContain("cull-staged-attachments.ts");
    expect(cron).toContain(`cd "${dir}"`);
    expect(existsSync(join(logDir, "turno-routines.log"))).toBe(true);
  });
});

describe("the VPS compose file", () => {
  const compose = () =>
    parse(
      readFileSync(join(root, "deploy", "vps", "docker-compose.yml"), "utf8"),
    ) as {
      services: Record<
        string,
        { mem_limit?: string; image?: string; env_file?: string[] }
      >;
    };

  /*
   * WITHOUT A CEILING the browser's own watchdog reads the whole VPS and never sees pressure, so it
   * keeps opening browsers until the kernel kills the container — and the database is in it.
   */
  test("gives the app container a memory ceiling, overridable from .env", () => {
    const limit = compose().services.turno?.mem_limit;
    // The literal text of a Compose interpolation, which is what the file must hold.
    const placeholder = ["$", "{TURNO_MEMORY_LIMIT:-3584m}"].join("");
    expect(limit).toBe(placeholder);
  });

  test("the ceiling the .env writes and the one compose falls back to are the same", () => {
    const written = writeEnv().TURNO_MEMORY_LIMIT;
    const fallback = compose()
      .services.turno?.mem_limit?.replace("${TURNO_MEMORY_LIMIT:-", "")
      .replace("}", "");
    expect(written).toBe(fallback);
  });

  /*
   * A page is ~740 MiB of Chromium and it outlives the run (#275); thirty idle minutes on a 4 GB box
   * is most of the ceiling held by browsers nobody is using.
   */
  test("closes an idle browser after ten minutes, overridable from .env", () => {
    const service = compose().services.turno as {
      environment?: Record<string, string>;
    };
    const placeholder = ["$", "{COMPUTER_BROWSER_IDLE_MS:-600000}"].join("");
    expect(service.environment?.COMPUTER_BROWSER_IDLE_MS).toBe(placeholder);
  });

  test("restarts a long-running browser after two hours, overridable from .env", () => {
    const service = compose().services.turno as {
      environment?: Record<string, string>;
    };
    const placeholder = ["$", "{COMPUTER_BROWSER_MAX_AGE_MS:-7200000}"].join(
      "",
    );
    expect(service.environment?.COMPUTER_BROWSER_MAX_AGE_MS).toBe(placeholder);
  });
});

describe("building the image on the server", () => {
  const script = () =>
    readFileSync(join(root, "scripts", "vps-build-image.sh"), "utf8");

  /*
   * THE BETA SERVER BUILDS ITS OWN IMAGE, so the script that does it has to refuse the two ways a
   * build on a small machine fails: not enough RAM for the app step, and not enough disk for the
   * layers. Both are checked before `docker build` starts, because failing at minute twenty costs
   * more than failing at second two.
   */
  test("refuses a build without the memory it needs, and names the swap", () => {
    const text = script();
    expect(text).toContain("MIN_MEMORY_KIB");
    expect(text).toContain("fallocate -l 4G /swapfile");
    expect(text).toContain("install-vps.sh --image-tar");
  });

  test("refuses a build without the disk it needs, without suggesting a volume prune", () => {
    const text = script();
    expect(text).toContain("MIN_DISK_KIB");
    expect(text).toContain("docker builder prune -af");
    expect(text).toContain("docker image prune -f");
    expect(text).toContain("volumes");
    expect(text).not.toContain("docker system prune");
  });

  /*
   * THE PREVIOUS IMAGE IS THE FIRST THING TO GIVE UP WHEN THE BUILD DOES NOT FIT. The running image
   * stays, and the build tags it as the next rollback; an older rollback is the database backup plus
   * a rebuild. The docs must say the same thing the script does.
   */
  test("frees the previous image before a build that does not fit, and documents the rebuild rollback", () => {
    const text = script();
    expect(text).toContain("docker rmi turno:previous");
    expect(text).toContain("database backup");
    expect(text).toContain("rebuild");
    const docs = readFileSync(join(root, "docs", "vps.md"), "utf8");
    expect(docs).toContain("turno:previous");
    expect(docs).toContain("reconstrução");
  });

  test("builds on the Ubuntu default whether buildx is there or not", () => {
    const text = script();
    expect(text).toContain("docker buildx version");
    expect(text).toContain("legacy builder");
    expect(text).not.toContain("docker build --progress=plain -t");
  });

  test("keeps the running image under a local rollback tag before the tag moves", () => {
    expect(script()).toContain('docker tag "$old_image" turno:previous');
  });

  /*
   * NOTHING LEAVES THE MACHINE. The whole point of building on the VPS is that the image is not
   * published; a `docker push` here would be the one thing the CEO's rule forbids on this path.
   * The one tag it writes is the local `turno:previous` above.
   */
  test("never pushes or logs in to a registry", () => {
    const text = script();
    expect(text).not.toMatch(/docker\s+push/);
    expect(text).not.toMatch(/docker\s+login/);
  });

  test("checks the image it built before telling anybody to deploy it", () => {
    const text = script();
    expect(text).toContain("/app/app/dist/index.html");
    expect(text).toContain("/opt/turno/hermes-runtime/python3");
  });
});

describe("the first-run walkthrough", () => {
  const walkthrough = () =>
    readFileSync(join(root, "docs", "vps-primeiro-uso.md"), "utf8");

  /*
   * THE CEO ASKED FOR A SHORT END-TO-END SCRIPT, and the failure it prevents is a walkthrough that
   * stops at "install" and leaves the person without the first login, a routine or the channel.
   */
  test("goes from the server to the first login, a routine and WhatsApp", () => {
    const text = walkthrough();
    for (const step of [
      "Contratar o servidor",
      "Apontar o domínio",
      "montar a imagem",
      "Instalar",
      "Entrar",
      "Conectar o WhatsApp",
      "Criar a primeira rotina",
    ]) {
      expect(text).toContain(step);
    }
  });

  test("says what success looks like at each step, and points at the full guide", () => {
    const text = walkthrough();
    expect(text).toContain("Deu certo quando");
    expect(text).toContain("docs/vps.md");
  });

  test("installs buildx before the build, explains the IP path and says the cron runs routines", () => {
    const text = walkthrough();
    expect(text).toContain("docker-buildx");
    expect(text).toContain("--public-url");
    expect(text).toContain("fire-routines.ts");
    expect(text).toContain("turno-routines.log");
  });

  test("reads the admin password from the installer's file, never from a chat", () => {
    expect(walkthrough()).toContain("/opt/turno/admin-password");
  });
});

describe("the update's disk guard and cleanup", () => {
  const executable = (path: string, body: string) => {
    writeFileSync(
      path,
      `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`,
      "utf8",
    );
    chmodSync(path, 0o755);
  };

  const sandbox = () => {
    const sandboxRoot = mkdtempSync(join(tmpdir(), "turno-update-disk-"));
    const dir = join(sandboxRoot, "turno");
    const bin = join(sandboxRoot, "bin");
    const cronDir = join(sandboxRoot, "cron.d");
    const logDir = join(sandboxRoot, "log");
    mkdirSync(dir, { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(dir, ".env"), "TURNO_IMAGE=turno:test\n", "utf8");
    copyFileSync(
      join(root, "scripts", "vps-cron.sh"),
      join(dir, "vps-cron.sh"),
    );
    chmodSync(join(dir, "vps-cron.sh"), 0o755);
    executable(join(bin, "ps"), "printf 'systemd\\n'");
    executable(join(bin, "systemctl"), "exit 0");
    executable(join(bin, "crontab"), "exit 0");
    return { sandboxRoot, dir, bin, cronDir, logDir };
  };

  /*
   * A FULL DISK MUST STOP BEFORE THE BACKUP AND THE CONTAINER. The build image's own 18 GiB guard
   * is in vps-build-image.sh; this guard covers the pull/unpack/update, which needs the new image
   * and turno:previous at the same time. The test forces the minimum above the machine's free space
   * and proves Docker was never called.
   */
  test("refuses an update below the minimum and says how to free space without deleting volumes", () => {
    const box = sandbox();
    const marker = join(box.sandboxRoot, "docker-called");
    executable(
      join(box.bin, "docker"),
      `printf called > ${JSON.stringify(marker)}\nexit 0`,
    );
    const result = Bun.spawnSync({
      cmd: ["bash", join(root, "scripts", "vps-update.sh"), "--no-backup"],
      env: {
        ...process.env,
        PATH: `${box.bin}:${process.env.PATH ?? ""}`,
        TURNO_DIR: box.dir,
        TURNO_UPDATE_MIN_DISK_KIB: "999999999",
        CRON_DIR: box.cronDir,
        LOG_DIR: box.logDir,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(1);
    const error = result.stderr.toString();
    expect(error).toContain("disco insuficiente");
    expect(error).toContain("docker builder prune -af");
    expect(error).toContain("docker image prune -f");
    expect(error).toContain("volumes");
    expect(existsSync(marker)).toBe(false);
  });

  /*
   * THE CLEANUP IS PART OF THE SUCCESS PATH, NOT OF THE ROLLBACK. It keeps the running image and
   * `turno:previous` (the rollback), removes only other `turno:*` tags and the builder cache, and
   * never reaches a volume. The fake Docker records every call so the assertions are about what
   * the script actually ran.
   */
  test("cleans the builder cache and old turno tags after health, keeping the rollback", () => {
    const box = sandbox();
    const dockerLog = join(box.sandboxRoot, "docker.log");
    executable(
      join(box.bin, "docker"),
      `printf '%s\\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose)
    shift
    while [ $# -gt 0 ]; do
      case "$1" in
        ps) printf 'cid\\n'; exit 0 ;;
        pull|up|logs) exit 0 ;;
      esac
      shift
    done
    exit 0 ;;
  inspect)
    case "$*" in
      *".Config.Image"*) printf 'turno:local\\n' ;;
      *".Image"*) printf 'sha256:old\\n' ;;
      *"State.Health"*) printf 'healthy\\n' ;;
      *) printf 'healthy\\n' ;;
    esac ;;
  tag) exit 0 ;;
  builder) exit 0 ;;
  image)
    case "$2" in prune|inspect) exit 0 ;; esac
    exit 0 ;;
  images)
    printf '%s\\n' 'turno:local' 'turno:previous' 'turno:old' 'caddy:2.8-alpine' ;;
  rmi) exit 0 ;;
  *) exit 0 ;;
esac`,
    );
    const output = execFileSync(
      "bash",
      [join(root, "scripts", "vps-update.sh"), "--local", "--no-backup"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${box.bin}:${process.env.PATH ?? ""}`,
          TURNO_DIR: box.dir,
          TURNO_UPDATE_MIN_DISK_KIB: "1",
          CRON_DIR: box.cronDir,
          LOG_DIR: box.logDir,
          DOCKER_LOG: dockerLog,
        },
      },
    );
    expect(output).toContain("atualização concluída");
    const log = readFileSync(dockerLog, "utf8");
    expect(log).toContain("tag sha256:old turno:previous");
    expect(log).toContain("builder prune -af");
    expect(log).toContain("image prune -f");
    expect(log).toContain("rmi turno:old");
    expect(log).not.toContain("rmi turno:previous");
    expect(log).not.toContain("rmi turno:local");
    expect(log).not.toContain("rmi caddy");
    expect(log).not.toContain("volume");
    expect(log).not.toContain("system prune");
    expect(log.indexOf("up -d turno")).toBeGreaterThan(-1);
    expect(log.indexOf("builder prune -af")).toBeGreaterThan(
      log.indexOf("up -d turno"),
    );
  });
});

/*
 * THE OPENBOT IMPORT IS A ONE-WAY DOOR WITH THE PERSON'S DATA ON THE OTHER SIDE. The wrapper's
 * default must be a local dry run that never opens ssh; `--apply` must be explicit, must back up
 * before writing, must refuse credential-shaped files before sending anything, and must remove the
 * copy from both machines. The fixture is the only source these tests ever read.
 */
describe("the OpenBot import to the VPS", () => {
  const script = readFileSync(
    join(root, "scripts", "import-openbot-vps.sh"),
    "utf8",
  );
  const preview = readFileSync(
    join(root, "server", "scripts", "import-openbot-preview.ts"),
    "utf8",
  );

  const fixture = () => {
    const dir = mkdtempSync(join(tmpdir(), "turno-import-fixture-"));
    cpSync(join(root, "server", "tests", "fixtures", "openbot"), dir, {
      recursive: true,
    });
    const sqlite = new SqliteDatabase(join(dir, "openbot.db"));
    sqlite.exec(
      readFileSync(
        join(root, "server", "tests", "fixtures", "openbot", "openbot.sql"),
        "utf8",
      ),
    );
    sqlite.close();
    return dir;
  };

  const fakeRemote = (dir: string, answers = false) => {
    const bin = join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    const marker = join(dir, "remote-called");
    const body = answers
      ? `case "$*" in
  *"mktemp -d /tmp/turno-stage."*) printf '%s\\n' /tmp/turno-stage.test ;;
  *"docker inspect"*) printf '%s\\n' healthy ;;
  *"stat -c %a"*)
    case "$*" in
      *turno.bundle*|*manifest.json*) printf '%s\\n' 600 ;;
      *) printf '%s\\n' 700 ;;
    esac
    ;;
  *"stat -c %U"*) printf '%s\\n' apiuser ;;
esac
`
      : "";
    for (const command of ["ssh", "scp"]) {
      const path = join(bin, command);
      writeFileSync(
        path,
        `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> ${JSON.stringify(
          marker,
        )}\n${body}exit 0\n`,
        "utf8",
      );
      chmodSync(path, 0o755);
    }
    return { bin, marker };
  };

  test("dry run is the default, calls the local preview and never opens ssh", () => {
    expect(script).toContain("APPLY=false");
    expect(script).toContain("import-openbot-preview.ts");
    expect(script).toContain("nenhum dado sai deste Mac");
    expect(preview).toContain("apply: false");
    expect(preview).not.toContain("createDatabase(");

    const dir = fixture();
    const remote = fakeRemote(dir);
    const report = join(dir, "preview.md");
    const result = Bun.spawnSync({
      cmd: [
        "bash",
        join(root, "scripts", "import-openbot-vps.sh"),
        "--source",
        dir,
        "--report",
        report,
      ],
      env: {
        ...process.env,
        PATH: `${remote.bin}:${process.env.PATH ?? ""}`,
        TURNO_IMPORT_NOW: "2026-02-15T12:00:00Z",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(0);
    expect(existsSync(remote.marker)).toBe(false);
    const text = readFileSync(report, "utf8");
    expect(text).toContain("Prévia por agente");
    expect(text).toContain("Janela de histórico");
    expect(text).toContain("Ana");
    expect(text).toContain("Bia");
    expect(text).toContain("Reconecte estas contas");
    expect(text).toContain("Claude");
    expect(text).toContain("OpenCode Go");
    expect(text).toContain("Diferencial");
    expect(text).not.toContain("THIS-MUST-NEVER-APPEAR");
  }, 30_000);

  /*
   * THE REAL INSTALL HAS TWO ROOTS. `openbot.db` lives in the app profile
   * (`~/Library/Application Support/OpenBot`), and the agents' `AGENTS.md` and `.agents/skills`
   * live in `~/OpenBot/Agents`. Copying only the profile gives every agent empty instructions and
   * zero skills — the fixture with both in one directory cannot catch it.
   */
  test("reads the agents from the workspace root when the database is in the app profile", () => {
    const source = fixture();
    const home = mkdtempSync(join(tmpdir(), "turno-import-home-"));
    const appDir = join(home, "Library", "Application Support", "OpenBot");
    mkdirSync(appDir, { recursive: true });
    cpSync(join(source, "openbot.db"), join(appDir, "openbot.db"));
    cpSync(join(source, "Agents"), join(home, "OpenBot", "Agents"), {
      recursive: true,
    });
    const remote = fakeRemote(home);
    const report = join(home, "preview.md");
    const result = Bun.spawnSync({
      cmd: [
        "bash",
        join(root, "scripts", "import-openbot-vps.sh"),
        "--report",
        report,
      ],
      env: {
        ...process.env,
        HOME: home,
        PATH: `${remote.bin}:${process.env.PATH ?? ""}`,
        TURNO_IMPORT_NOW: "2026-02-15T12:00:00Z",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(0);
    expect(readFileSync(`${report}.metrics.txt`, "utf8")).toContain("skills=1");
    const ana = readFileSync(report, "utf8")
      .split("\n")
      .find((line) => line.includes("Ana (`agent_ana`)"));
    expect(ana).toBeDefined();
    expect(ana).toContain("| 192 |");
  }, 30_000);

  test("stage prints the bundle id and leaves the package for the screen", () => {
    const dir = fixture();
    const home = mkdtempSync(join(tmpdir(), "turno-stage-home-"));
    const remote = fakeRemote(dir, true);
    const result = Bun.spawnSync({
      cmd: [
        "bash",
        join(root, "scripts", "import-openbot-vps.sh"),
        "--stage",
        "--source",
        dir,
        "--host",
        "fake@example.com",
      ],
      env: {
        ...process.env,
        HOME: home,
        PATH: `${remote.bin}:${process.env.PATH ?? ""}`,
        TURNO_IMPORT_NOW: "2026-02-15T12:00:00Z",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(0);
    const text = result.stdout.toString();
    expect(text).toMatch(/bundle_id=[A-Za-z0-9_-]+/);
    expect(text).toContain("bundle_path=/opt/data/imports/");
    expect(text).toContain("turno.bundle");
    const calls = readFileSync(remote.marker, "utf8");
    expect(calls).toContain(
      "install -d -m 0700 -o 'apiuser' -g 'apiuser' '/opt/data/imports",
    );
    expect(calls).toContain("docker cp");
    expect(calls).toContain("turno.bundle");
    expect(calls).toContain("chmod 600");
    expect(calls).toContain("stat -c %a");
    expect(calls).not.toContain("import-openbot.ts");
  }, 30_000);

  test("stage rejects a bad host before packaging or ssh", () => {
    const dir = fixture();
    const remote = fakeRemote(dir);
    const result = Bun.spawnSync({
      cmd: [
        "bash",
        join(root, "scripts", "import-openbot-vps.sh"),
        "--stage",
        "--source",
        dir,
        "--host",
        "bad host",
      ],
      env: {
        ...process.env,
        PATH: `${remote.bin}:${process.env.PATH ?? ""}`,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("--host");
    expect(existsSync(remote.marker)).toBe(false);
  }, 30_000);

  test("local stage writes only the bundle and manifest, never the raw database", () => {
    const dir = fixture();
    const home = mkdtempSync(join(tmpdir(), "turno-local-home-"));
    const staging = mkdtempSync(join(tmpdir(), "turno-local-staging-"));
    const result = Bun.spawnSync({
      cmd: [
        "bash",
        join(root, "scripts", "import-openbot-vps.sh"),
        "--stage",
        "--local",
        "--source",
        dir,
      ],
      env: {
        ...process.env,
        HOME: home,
        TURNO_IMPORT_STAGING_DIR: staging,
        TURNO_IMPORT_NOW: "2026-02-15T12:00:00Z",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(0);
    const match = result.stdout.toString().match(/bundle_id=([A-Za-z0-9_-]+)/);
    expect(match?.[1]).toBeDefined();
    const staged = join(staging, match?.[1] ?? "");
    expect(statSync(join(staged, "turno.bundle")).mode & 0o777).toBe(0o600);
    expect(statSync(join(staged, "manifest.json")).mode & 0o777).toBe(0o600);
    expect(existsSync(join(staged, "openbot.db"))).toBe(false);
    expect(existsSync(join(staged, "Agents"))).toBe(false);
    const manifest = JSON.parse(
      readFileSync(join(staged, "manifest.json"), "utf8"),
    ) as { id: string; counts: { agents: number } };
    expect(manifest.id).toBe(match?.[1]);
    expect(manifest.counts.agents).toBe(3);
  }, 30_000);

  test("apply without an owner stops before packaging or ssh", () => {
    const dir = fixture();
    const remote = fakeRemote(dir);
    const result = Bun.spawnSync({
      cmd: [
        "bash",
        join(root, "scripts", "import-openbot-vps.sh"),
        "--apply",
        "--source",
        dir,
      ],
      env: {
        ...process.env,
        PATH: `${remote.bin}:${process.env.PATH ?? ""}`,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("--owner");
    expect(existsSync(remote.marker)).toBe(false);
  });

  test("a .env inside a skill stops the package before anything leaves the Mac", () => {
    const dir = fixture();
    const remote = fakeRemote(dir);
    writeFileSync(
      join(
        dir,
        "Agents",
        "agent_ana",
        ".agents",
        "skills",
        "relatorio",
        ".env",
      ),
      "OPENAI_API_KEY=placeholder\n",
      "utf8",
    );
    const result = Bun.spawnSync({
      cmd: [
        "bash",
        join(root, "scripts", "import-openbot-vps.sh"),
        "--apply",
        "--source",
        dir,
        "--owner",
        "deploy@example.com",
        "--host",
        "fake@example.com",
        "--report",
        join(dir, "apply.md"),
      ],
      env: {
        ...process.env,
        PATH: `${remote.bin}:${process.env.PATH ?? ""}`,
        TURNO_IMPORT_NOW: "2026-02-15T12:00:00Z",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("credencial");
    expect(existsSync(remote.marker)).toBe(false);
  });

  test("the filtered database has only the importer's tables and columns, and the history window", () => {
    const dir = fixture();
    const sqlite = new SqliteDatabase(join(dir, "openbot.db"));
    sqlite.exec(`
      CREATE TABLE orchestration_events (id TEXT, text TEXT);
      INSERT INTO orchestration_events VALUES ('e1', 'sk-orchestration-SECRET');
      ALTER TABLE projection_agents ADD COLUMN private_note TEXT;
      UPDATE projection_agents SET private_note = 'ghp-private-SECRET';
    `);
    sqlite.close();
    const out = join(dir, "filtered.db");
    const metrics = join(dir, "metrics.txt");
    const result = Bun.spawnSync({
      cmd: [
        "bun",
        join(root, "server", "scripts", "filter-openbot-db.ts"),
        "--source",
        join(dir, "openbot.db"),
        "--out",
        out,
        "--history-days",
        "30",
        "--now",
        "2026-02-15T12:00:00Z",
        "--metrics",
        metrics,
      ],
      env: process.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(0);
    const filtered = new SqliteDatabase(out, { readonly: true });
    const tables = filtered
      .query("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(tables).toContain("projection_agents");
    expect(tables).not.toContain("orchestration_events");
    const columns = filtered
      .query("PRAGMA table_info(projection_agents)")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(columns).toEqual(["id", "agent_json"]);
    expect(columns).not.toContain("private_note");
    expect(
      (
        filtered
          .query("SELECT count(*) AS n FROM projection_threads")
          .get() as { n: number }
      ).n,
    ).toBe(1);
    expect(
      (
        filtered
          .query("SELECT count(*) AS n FROM projection_thread_messages")
          .get() as { n: number }
      ).n,
    ).toBe(300);
    filtered.close();
    const numbers = readFileSync(metrics, "utf8");
    expect(numbers).toContain("conversations_included=1");
    expect(numbers).toContain("conversations_excluded=1");
    expect(numbers).toContain("messages_included=300");
    expect(numbers).toContain("messages_excluded=8");
  });

  test("the default report is outside the repository, in a 0700 directory", () => {
    const dir = fixture();
    const remote = fakeRemote(dir);
    const home = mkdtempSync(join(tmpdir(), "turno-import-home-"));
    const result = Bun.spawnSync({
      cmd: [
        "bash",
        join(root, "scripts", "import-openbot-vps.sh"),
        "--source",
        dir,
      ],
      env: {
        ...process.env,
        HOME: home,
        PATH: `${remote.bin}:${process.env.PATH ?? ""}`,
        TURNO_IMPORT_NOW: "2026-02-15T12:00:00Z",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(0);
    expect(existsSync(remote.marker)).toBe(false);
    const reportDir = join(home, "Downloads", "turno-import");
    expect(statSync(reportDir).mode & 0o777).toBe(0o700);
    const files = readdirSync(reportDir);
    const report = files.find(
      (name) => name.endsWith(".md") && !name.endsWith(".manifest.txt"),
    );
    expect(report).toBeDefined();
    expect(statSync(join(reportDir, report as string)).mode & 0o777).toBe(
      0o600,
    );
    expect(files).toContain(`${report}.metrics.txt`);
    const inRepo = execFileSync(
      "find",
      [root, "-maxdepth", "1", "-name", "openbot-import-preview-*"],
      { encoding: "utf8" },
    ).trim();
    expect(inRepo).toBe("");
  }, 30_000);

  test("apply is explicit, backs up before writing and cleans both sides", () => {
    expect(script).toContain("trap cleanup EXIT INT TERM");
    expect(script).toContain("vps-backup.sh");
    expect(script).toContain("docker cp");
    expect(script).toContain("--apply");
    expect(script).toContain("--owner");
    expect(script).toContain("model-accounts");
    expect(script).toContain("auth.json");
    expect(script).toContain("symlink");
    expect(script).toContain("arquivo de credencial no pacote");
    expect(script).toContain("rm -rf -- '$REMOTE_TMP'");
    expect(script).toContain("rm -rf -- '$CONTAINER_TMP'");
    expect(script).toContain('rm -rf -- "$STAGING"');
    expect(script).toContain("filter-openbot-db.ts");
    expect(script).toContain("--history-days");
    expect(script).toContain("Downloads/turno-import");
    expect(script).toContain("install -d -m 0700 -o root -g root");
    expect(script).toContain("chown -R root:root");
    expect(script).toContain("chmod -R go-rwx");
    expect(script).toContain("CONTAINER_MODE");
    expect(script.indexOf("vps-backup.sh")).toBeLessThan(
      script.indexOf("import-openbot.ts --source"),
    );
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain(
      "openbot-import-preview-*",
    );
  });
});
