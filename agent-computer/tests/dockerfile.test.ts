import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dockerfile = readFileSync(join(import.meta.dir, "../Dockerfile"), "utf8");
const vpsDockerfile = readFileSync(
  join(import.meta.dir, "../../Dockerfile"),
  "utf8",
);
const ghWrapper = readFileSync(
  join(import.meta.dir, "../gh-wrapper.sh"),
  "utf8",
);

/*
 * The official image is the computer the team works on (#206). It needs git and gh like any
 * developer's machine, at versions fixed on amd64 and arm64, and it must not inherit anybody's
 * GitHub session: the token is the person's TurnoGit one, handed to the shell at run time (#222).
 */
test("the official image carries git and gh from fixed versions", () => {
  expect(dockerfile).toContain("ARG GIT_VERSION=1:2.43.0-1ubuntu7.4");
  expect(dockerfile).toContain(`git="$\{GIT_VERSION}"`);
  expect(dockerfile).toContain("ARG GH_VERSION=2.104.0");
  expect(dockerfile).toContain(
    `gh_$\{GH_VERSION}_linux_$(dpkg --print-architecture).deb`,
  );
  expect(dockerfile).toContain(
    "COPY agent-computer/gh-wrapper.sh /usr/local/bin/gh",
  );
  expect(ghWrapper).toContain("TURNO_GH_TOKEN_URL");
  expect(ghWrapper).toContain("TURNO_GH_TOKEN_FILE");
  expect(ghWrapper).toContain("COMPUTER_TOKEN");
  expect(ghWrapper).toContain(`exec "$\{TURNO_GH_REAL:-/usr/bin/gh}" "$@"`);
});

test("the VPS image carries the same git and gh as the computer image", () => {
  expect(vpsDockerfile).toContain("ARG GIT_VERSION=1:2.43.0-1ubuntu7.4");
  expect(vpsDockerfile).toContain(`git="$\{GIT_VERSION}"`);
  expect(vpsDockerfile).toContain("ARG GH_VERSION=2.104.0");
  expect(vpsDockerfile).toContain(
    `gh_$\{GH_VERSION}_linux_$(dpkg --print-architecture).deb`,
  );
  expect(vpsDockerfile).toContain(
    "COPY agent-computer/gh-wrapper.sh /usr/local/bin/gh",
  );
});

test("the recorder typecheck does not depend on a PATH-installed tsc", () => {
  const extension = JSON.parse(
    readFileSync(join(import.meta.dir, "../../extension/package.json"), "utf8"),
  ) as { scripts: { typecheck: string } };
  expect(extension.scripts.typecheck).toContain(
    "../node_modules/typescript/bin/tsc",
  );
});

test("it carries no host GitHub session or credential file", () => {
  expect(dockerfile).not.toContain(".config/gh");
  expect(dockerfile).not.toContain("hosts.yml");
  expect(dockerfile).not.toContain("GITHUB_TOKEN=");
});

/*
 * THE API'S WRITABLE DIRECTORIES ARE A VOLUME AT /opt/data. The API runs as apiuser and creates one
 * 0700 home per person under /opt/data/model-accounts, and the Claude/Grok plan accounts under
 * /opt/data/profiles. A volume created before those directories existed was root-owned, and every
 * Add account failed with EACCES before the helper ran. The image owns both for a new volume, and
 * the oneshot owns them again for an existing one.
 */
test("the VPS image owns the model-account and profiles directories for the API user", () => {
  for (const directory of ["model-accounts", "profiles"]) {
    const line = `install -d -m 0700 -o apiuser -g apiuser /opt/data/${directory}`;
    expect(vpsDockerfile).toContain(line);
    const boot = readFileSync(
      join(import.meta.dir, "../../docker/s6/scripts/model-accounts-home.sh"),
      "utf8",
    );
    expect(boot).toContain(line);
  }
  expect(
    existsSync(
      join(import.meta.dir, "../../docker/s6/s6-rc.d/model-accounts-home/up"),
    ),
  ).toBe(true);
  expect(
    existsSync(
      join(
        import.meta.dir,
        "../../docker/s6/s6-rc.d/api/dependencies.d/model-accounts-home",
      ),
    ),
  ).toBe(true);
});

/*
 * THE STATIC CHECK DOES NOT PROVE THE HELPER RUNS. With TURNO_TEST_IMAGE set to a built image, this
 * runs the real providers operation as apiuser, from a home under the real vault path, exactly as
 * the API does. It is skipped when no image is available, as in a plain `bun test` checkout.
 */
const vpsImage = process.env.TURNO_TEST_IMAGE?.trim();
test.skipIf(!vpsImage)(
  "the VPS image runs the providers helper against the real model-account vault",
  () => {
    const script = [
      "set -eu",
      "test -w /opt/data/profiles",
      "home=/opt/data/model-accounts/providers-test",
      'rm -rf "$home"',
      'mkdir -p "$home"',
      'chmod 700 "$home"',
      "printf 'auth:\\n  adopt_external_logins: false\\n' > \"$home/config.yaml\"",
      'printf \'{}\' | HOME="$home" HERMES_HOME="$home" HERMES_DISABLE_LAZY_INSTALLS=1 /opt/turno/hermes-runtime/python3 -I /app/server/scripts/hermes-model-accounts.py /opt/turno/hermes-runtime/src openrouter providers',
    ].join("\n");
    const output = execFileSync(
      "docker",
      [
        "run",
        "--rm",
        "--entrypoint",
        "/bin/sh",
        "-u",
        "apiuser",
        vpsImage as string,
        "-lc",
        script,
      ],
      { encoding: "utf8" },
    );
    expect(output).toContain('"providers"');
    expect(output).toContain('"openrouter"');
  },
  60_000,
);
