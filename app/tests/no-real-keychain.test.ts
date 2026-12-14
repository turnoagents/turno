import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keychainRefusal } from "./no-real-keychain";

test("the rule refuses the real claude, security, and a Chrome without the mock keychain (#467)", () => {
  expect(keychainRefusal("security", ["find-generic-password"])).toContain(
    "Keychain",
  );
  expect(keychainRefusal("claude")).toContain("Keychain");
  expect(
    keychainRefusal(
      "/Users/someone/Library/Application Support/OpenBot/claude",
    ),
  ).toContain("Keychain");
  expect(keychainRefusal("/opt/google/chrome", ["--headless"])).toContain(
    "mock",
  );
  expect(
    keychainRefusal("/opt/google/chrome", ["--use-mock-keychain"]),
  ).toBeNull();
  expect(keychainRefusal("bun", ["test"])).toBeNull();
  expect(keychainRefusal(join(tmpdir(), "fixture", "claude"))).toBeNull();
});

test("starting them from a test throws before anything runs (#467)", () => {
  expect(() => Bun.spawnSync(["security", "list-keychains"])).toThrow(
    /no real Keychain/,
  );
  expect(() => Bun.spawn(["claude", "--version"])).toThrow(/no real Keychain/);
  expect(() => Bun.spawn({ cmd: ["security", "dump-keychain"] })).toThrow(
    /no real Keychain/,
  );
  const cp =
    require("node:child_process") as typeof import("node:child_process");
  expect(() => cp.spawnSync("security", ["list-keychains"])).toThrow(
    /no real Keychain/,
  );
  expect(() => cp.execSync("security find-generic-password -s x")).toThrow(
    /no real Keychain/,
  );
});

test("a claude the test wrote itself, under the temp folder, still runs (#467)", () => {
  const dir = mkdtempSync(join(tmpdir(), "fake-claude-"));
  const fake = join(dir, "claude");
  writeFileSync(fake, "#!/bin/sh\necho fixture\n");
  chmodSync(fake, 0o755);
  const result = Bun.spawnSync([fake]);
  expect(result.stdout.toString().trim()).toBe("fixture");
});
