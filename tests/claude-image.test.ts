import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * The image installs the PUBLISHED Claude Code and refuses any other bytes.
 *
 * WHAT WENT WRONG WITHOUT THIS. The Claude Plan needs a binary the server can pin with
 * HERMES_CLAUDE_CODE_SHA256, and the npm package `@anthropic-ai/claude-agent-sdk-linux-x64` looks
 * like it provides one. It does not provide the published build: at SDK 0.3.322 that file is
 * 326 MB with SHA-256 bfb3703a…, while the official 2.1.325 linux-x64 is 365,842,960 bytes with
 * SHA-256 0dc4f4a9… (both measured on 14/11). An image built from npm would run a binary nobody
 * could match against Anthropic's manifest, and the boot check would either refuse it forever or,
 * worse, be relaxed to accept it.
 *
 * So the four checksums of the release are written into the Dockerfiles, the build downloads from
 * the manifest's own URL and verifies with `sha256sum -c`, and this test reads those numbers
 * rather than trusting a comment.
 *
 * The last case is the one the brief asked for: an image given a checksum that does not match its
 * binary must fail the build, not warn. It runs the verification the Dockerfile runs, against a
 * file whose hash is known, and expects a non-zero status.
 */

const root = join(import.meta.dir, "..");

function read(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

/** The `RUN` that would host the claude-code build, whatever it is called. */
function installScript(): string {
  return read("server/scripts/claude-code-install.sh");
}

describe("the Claude Code the image ships", () => {
  test("is the published one, verified against its manifest before it is used", () => {
    const script = installScript();
    // Downloaded from the release, per platform, and checked — in the build, not at boot.
    expect(script).toContain(
      "https://downloads.claude.ai/claude-code-releases/${VERSION}/${PLATFORM}/claude",
    );
    expect(script).toMatch(/sha256sum -c -/);
    // The npm build is not the published one; it must be gone, not merely unused.
    expect(script).toMatch(/rm -rf .*claude-agent-sdk-linux-/);
    // The adapter is pointed at the verified binary, which is its own variable.
    expect(script).toContain("CLAUDE_CODE_EXECUTABLE=${PREFIX}/bin/claude");
    // And the server's three, so a profile can be provisioned with no manual configuration.
    expect(script).toContain("HERMES_CLAUDE_CODE_SHA256=${SHA256}");
    expect(script).toContain(
      "HERMES_CLAUDE_CODE_ACP_COMMAND=${PREFIX}/claude-agent-acp/node_modules/.bin/claude-agent-acp",
    );
  });

  test("runs in both images that need it, and the adapter comes from the lockfile", () => {
    for (const dockerfile of ["Dockerfile", "server/Dockerfile"]) {
      const source = read(dockerfile);
      expect(source).toContain("server/scripts/claude-code-install.sh");
      expect(source).toContain("server/claude-agent-acp");
    }
    const script = installScript();
    // `npm ci`, never `npm install`: the reviewed lockfile is the integrity check for the adapter.
    expect(script).toContain("npm ci --omit=dev");
  });

  test("the hash reaches the server without anyone configuring it", () => {
    // The image writes it beside the binary, because a Dockerfile cannot carry one value per
    // TARGETARCH; the server reads it when the variable is unset. Both images must name the file.
    for (const dockerfile of ["Dockerfile", "server/Dockerfile"]) {
      expect(read(dockerfile)).toContain(
        "HERMES_CLAUDE_CODE_SHA256_FILE=/opt/turno/claude/claude-code.sha256",
      );
    }
    expect(installScript()).toContain('>"${PREFIX}/claude-code.sha256"');
    expect(read("server/src/index.ts")).toContain(
      "readClaudeCodeSha256(process.env)",
    );
  });

  test("the gateway image can run the adapter, which is a Node program", () => {
    // `@agentclientprotocol/claude-agent-acp` is `#!/usr/bin/env node` and needs node >= 22. The
    // Hermes gateway stage is Ubuntu with a Python runtime and no Node at all, so without this the
    // adapter is installed correctly and still cannot start.
    const source = read("server/Dockerfile");
    expect(source).toContain(
      "FROM node:24.18.1-bookworm-slim AS node-toolchain",
    );
    expect(source).toMatch(
      /FROM hermes-runtime AS hermes-gateway[\s\S]*COPY --from=node-toolchain \/usr\/local \/usr\/local/,
    );
  });

  test("the server and the images agree on the version and both architectures", () => {
    const script = installScript();
    // One case per architecture, each naming its own release platform.
    expect(script).toContain("amd64) PLATFORM=linux-x64");
    expect(script).toContain("arm64) PLATFORM=linux-arm64");
    // The version lives in the Dockerfiles, once per image, and the two must not drift.
    const versions = ["Dockerfile", "server/Dockerfile"].map(
      (file) => read(file).match(/CLAUDE_CODE_VERSION=([0-9.]+)/)?.[1],
    );
    expect(versions[0]).toBeTruthy();
    expect(versions).toEqual([versions[0], versions[0]]);
    // And each one names the checksum of the architecture it builds, both of them.
    for (const dockerfile of ["Dockerfile", "server/Dockerfile"]) {
      const source = read(dockerfile);
      expect(source).toMatch(/CLAUDE_CODE_SHA256_AMD64=[0-9a-f]{64}/);
      expect(source).toMatch(/CLAUDE_CODE_SHA256_ARM64=[0-9a-f]{64}/);
      // The gateway stage spells `TARGETARCH` with a default, the root one without: both select
      // the arm64 checksum the same way, so the check accepts either spelling.
      expect(source).toMatch(
        /Wanted="CLAUDE_CODE_SHA256_AMD64"; \[ "\$\{TARGETARCH(:-amd64)?\}" = "arm64" \]/,
      );
    }
  });

  test("the checksums are the ones Anthropic publishes for that version", () => {
    const manifest = JSON.parse(
      read("server/claude-agent-acp/claude-code.manifest.json"),
    ) as {
      version: string;
      platforms: Record<string, { checksum: string; size: number }>;
    };
    const dockerfile = read("Dockerfile");
    const version = dockerfile.match(/CLAUDE_CODE_VERSION=([0-9.]+)/)?.[1];
    expect(manifest.version).toBe(version);
    for (const [arch, platform] of [
      ["AMD64", "linux-x64"],
      ["ARM64", "linux-arm64"],
    ] as const) {
      const pinned = dockerfile.match(
        new RegExp(`CLAUDE_CODE_SHA256_${arch}=([0-9a-f]{64})`),
      )?.[1];
      expect(pinned).toBe(manifest.platforms[platform]!.checksum);
    }
  });
});

describe("a binary that does not match its checksum", () => {
  /** The same three lines the Dockerfile runs, against a file written here. */
  function verify(file: string, expected: string): number {
    const result = Bun.spawnSync(
      ["sh", "-c", `echo "${expected}  ${file}" | sha256sum -c -`],
      { stdout: "pipe", stderr: "pipe" },
    );
    return result.exitCode ?? 1;
  }

  test("is refused, and the build would stop there", async () => {
    // A directory of its own: the build's subjects are files whose hash is known.
    const { mkdtemp } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const directory = await mkdtemp(join(tmpdir(), "claude-sha-"));
    await Bun.write(join(directory, "ok"), "published bytes\n");
    const good = new Bun.CryptoHasher("sha256")
      .update("published bytes\n")
      .digest("hex");

    expect(verify(join(directory, "ok"), good)).toBe(0);
    // One byte different, which is what a replaced or patched binary is.
    await Bun.write(join(directory, "bad"), "published byteS\n");
    expect(verify(join(directory, "bad"), good)).not.toBe(0);
    // And a checksum from the wrong release, which is what the npm build would be.
    expect(
      verify(
        join(directory, "ok"),
        "bfb3703ad5380242328459bc62ada4bde8ae7ba57c6e1eeadb9c00e08874c478",
      ),
    ).not.toBe(0);
  });
});
