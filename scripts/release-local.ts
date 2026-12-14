#!/usr/bin/env bun
/**
 * Builds the Turno images and the release artifacts a local desktop install can consume, without
 * pushing a tag, an image or a GitHub release.
 *
 *   TURNO_RELEASE_REPOSITORY=turno/turno bun scripts/release-local.ts --version v0.0.0-turno-dev
 *
 * The public workflow (.github/workflows/images.yml) builds the same components for every platform
 * and pins them by digest. This script is the local counterpart: it builds the two images the
 * personal beta actually starts (the worker uses the server image) and writes a manifest that names
 * them by tag. `dist-release/release/` is the tree `TURNO_RELEASE_SOURCE` points the desktop at.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Whose registry our images are built for, from the one file that names it (`UPSTREAM-2`).
 *
 * `ghcr.io/turno` is NOT ours: `turno` on GitHub is somebody else's user account, not an
 * organization. A locally built image is therefore tagged under a name that must never be pulled
 * from a network — the desktop refuses to fetch our own images and asks for a reinstall instead.
 * The value changes in `shared/image-registry.json` when the CEO creates the organization.
 */
export const IMAGE_REGISTRY: { owner: string; registry: string } = JSON.parse(
  readFileSync(
    join(import.meta.dir, "..", "shared", "image-registry.json"),
    "utf8",
  ),
);

/** `ghcr.io/<owner>`, which image names are built from (`ghcr.io/turno/turno-server`). */
export function imageRegistryPrefix(): string {
  return `${IMAGE_REGISTRY.registry}/${IMAGE_REGISTRY.owner.toLowerCase()}`;
}

/** The repository an image is published under, as the release names it: `turno-server`. */
export function imageRepository(image: string): string {
  return `turno-${image}`;
}

/** The tag a built image carries; the local manifest names the same reference. */
export function localImageTag(image: string, version: string): string {
  return `${imageRegistryPrefix()}/${imageRepository(image)}:${version}`;
}

/** The image names the release manifest requires, and what the personal beta starts. */
export const LOCAL_IMAGES = [
  "server",
  "agent-computer",
  "supervisor",
  "agent-bot",
  "agent-langgraph",
  "agent-claude-sdk",
  "agent-langgraph-agui",
] as const;

/** The images this script builds; the rest are placeholders the personal edition never starts. */
const BUILT = ["server", "agent-computer"] as const;

export type LocalImageManifest = {
  version: string;
  images: Record<string, { reference: string }>;
};

/**
 * The manifest for a local build. A tag, not a digest: this is the development release, where the
 * images are built on the same machine and never leave it. The public workflow pins digests.
 */
export function localImageManifest(
  version: string,
  /** Kept in the signature so callers say which release this is; the namespace is the catalog's. */
  _repository: string,
): LocalImageManifest {
  const images: LocalImageManifest["images"] = {};
  for (const image of LOCAL_IMAGES) {
    images[image] = {
      reference: (BUILT as readonly string[]).includes(image)
        ? localImageTag(image, version)
        : "busybox:1.37",
    };
  }
  return { version, images };
}

function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const root = resolve(import.meta.dir, "..");

function run(cmd: string, args: string[]): void {
  execFileSync(cmd, args, { stdio: "inherit", cwd: root });
}

if (import.meta.main) {
  const version = arg("version");
  const repository = (
    arg("repository") ??
    process.env.TURNO_RELEASE_REPOSITORY ??
    "turno/turno"
  ).trim();
  const out = resolve(root, arg("out") ?? "dist-release");

  if (!version || !/^v\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version))
    throw new Error(
      "Pass --version vMAJOR.MINOR.PATCH (a beta suffix is allowed).",
    );
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository))
    throw new Error("TURNO_RELEASE_REPOSITORY must be owner/repository.");

  /*
   * The release's identity (`repository`) and the registry our images are tagged under are two
   * different things: the first says which release this is, the second whose namespace a built
   * image belongs to. Printing both is what stops them being confused again.
   */
  console.log(
    `Building ${version} for ${repository}; images tagged under ${imageRegistryPrefix()}`,
  );
  // One at a time: in parallel the two builds run the Docker VM out of memory on a Mac.
  run("docker", ["compose", "build", "server"]);
  run("docker", ["compose", "build", "agent-computer"]);
  // The Hermes gateway the personal beta's `hermes` service runs: the same pinned runtime as the
  // server image (server/scripts/hermes-runtime-install.sh), built as its own target, tagged for
  // the compose default HERMES_IMAGE=turno-hermes:local. Not pushed.
  run("docker", [
    "build",
    "--target",
    "hermes-gateway",
    "-f",
    "server/Dockerfile",
    "-t",
    "turno-hermes:local",
    "-t",
    `turno-hermes:${version}`,
    ".",
  ]);

  for (const image of BUILT) {
    const source =
      image === "server"
        ? "openbot-server:latest"
        : "openbot-agent-computer:latest";
    run("docker", ["tag", source, localImageTag(image, version)]);
  }

  const manifest = localImageManifest(version, repository);
  const release = join(out, "release");
  const download = join(release, "releases", "download", version);
  const archive = join(release, "archive", "refs", "tags");
  mkdirSync(download, { recursive: true });
  mkdirSync(archive, { recursive: true });
  writeFileSync(
    join(download, "container-images.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  writeFileSync(
    join(release, "latest"),
    `${JSON.stringify({ tag_name: version })}\n`,
  );
  run("git", [
    "archive",
    "--format=tar.gz",
    `--prefix=${version}/`,
    "-o",
    join(archive, `${version}.tar.gz`),
    "HEAD",
  ]);

  console.log("");
  console.log(`Artifacts in ${out}`);
  console.log(`  ${join(download, "container-images.json")}`);
  console.log(`  ${join(archive, `${version}.tar.gz`)}`);
  console.log("");
  console.log("Serve them for a local desktop install:");
  console.log(`  (cd ${out} && python3 -m http.server 8765 --bind 127.0.0.1)`);
  console.log(`  TURNO_RELEASE_SOURCE=http://127.0.0.1:8765/release`);
  console.log("");
  console.log("Nothing was pushed, tagged or published.");
}
