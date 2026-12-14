import { expect, test } from "bun:test";
import {
  LOCAL_IMAGES,
  localImageManifest,
  localImageTag,
} from "./release-local";

test("a local manifest names the built images by tag and fills the rest the personal beta never starts", () => {
  const manifest = localImageManifest("v0.1.0-beta.1", "turno/turno");
  expect(manifest.version).toBe("v0.1.0-beta.1");
  expect(Object.keys(manifest.images).sort()).toEqual([...LOCAL_IMAGES].sort());
  expect(manifest.images.server?.reference).toBe(
    "ghcr.io/turnoagents/turno-server:v0.1.0-beta.1",
  );
  expect(manifest.images["agent-computer"]?.reference).toBe(
    "ghcr.io/turnoagents/turno-agent-computer:v0.1.0-beta.1",
  );
  for (const placeholder of [
    "supervisor",
    "agent-bot",
    "agent-langgraph",
    "agent-claude-sdk",
    "agent-langgraph-agui",
  ])
    expect(manifest.images[placeholder]?.reference).toBe("busybox:1.37");
});

test("the owner's case does not leak into a registry path", () => {
  expect(
    localImageManifest("v0.1.0", "Turno/Turno").images.server?.reference,
  ).toBe("ghcr.io/turnoagents/turno-server:v0.1.0");
});

test("a built image is tagged with the reference the manifest names", () => {
  const manifest = localImageManifest("v0.1.0", "turno/turno");
  for (const image of ["server", "agent-computer"] as const)
    expect(manifest.images[image]?.reference).toBe(
      localImageTag(image, "v0.1.0"),
    );
});

test("the tag keeps the release repository instead of a hyphenated owner", () => {
  expect(localImageTag("server", "v0.1.0")).toBe(
    "ghcr.io/turnoagents/turno-server:v0.1.0",
  );
  expect(localImageTag("agent-computer", "v0.1.0")).toBe(
    "ghcr.io/turnoagents/turno-agent-computer:v0.1.0",
  );
});
