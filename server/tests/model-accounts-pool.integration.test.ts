import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModelAccountsPool } from "../src/model-accounts/pool";
import {
  createLoginRegistry,
  LoginError,
} from "../src/model-accounts/subscriptions";

const source = process.env.HERMES_TEST_SOURCE;
const python = process.env.HERMES_TEST_PYTHON;

describe.skipIf(!source || !python)("Hermes model accounts integration", () => {
  let root: string;
  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  test("two people and the company never share their pools", async () => {
    root = await mkdtemp(join(tmpdir(), "openbot-model-accounts-"));
    const pool = createModelAccountsPool({
      root,
      source: source as string,
      python: python as string,
      script: join(import.meta.dir, "../scripts/hermes-model-accounts.py"),
    });
    const alice = { kind: "person" as const, userId: "alice" };
    const bob = { kind: "person" as const, userId: "bob" };
    const company = { kind: "company" as const };
    const created = await pool.invoke(alice, "openrouter", "add", {
      apiKey: "fake-key-not-in-response",
      label: "Personal",
    });
    expect(JSON.stringify(created)).not.toContain("fake-key-not-in-response");
    expect(
      (
        (await pool.invoke(bob, "openrouter", "list", {})) as {
          accounts: unknown[];
        }
      ).accounts,
    ).toHaveLength(0);
    expect(
      (
        (await pool.invoke(company, "openrouter", "list", {})) as {
          accounts: unknown[];
        }
      ).accounts,
    ).toHaveLength(0);
    expect(
      (
        (await pool.invoke(alice, "openrouter", "list", {})) as {
          accounts: unknown[];
        }
      ).accounts,
    ).toHaveLength(1);
    const homes = await readdir(root);
    expect(homes).toHaveLength(3);
    for (const name of homes)
      expect((await stat(join(root, name))).mode & 0o777).toBe(0o700);
  });

  test("the real relay helper refuses Claude, and its failure reaches the registry without a secret", async () => {
    root = await mkdtemp(join(tmpdir(), "openbot-model-login-"));
    const pool = createModelAccountsPool({
      root,
      source: source as string,
      python: python as string,
      script: join(import.meta.dir, "../scripts/hermes-model-accounts.py"),
      loginScript: join(import.meta.dir, "../scripts/hermes-model-login.py"),
    });
    const registry = createLoginRegistry<{ kind: "person"; userId: string }>({
      spawn: (scope, provider, label) =>
        pool.spawnLogin(scope, provider, label),
      ownerOf: (scope) => `person:${scope.userId}`,
      onDone: async () => {
        throw new Error("must not persist: no login completed");
      },
      firstEventMs: 20_000,
    });
    const alice = { kind: "person" as const, userId: "alice" };
    let thrown: unknown = null;
    try {
      await registry.start(alice, "anthropic", "Claude");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(LoginError);
    expect((thrown as LoginError).code).toBe("login_failed");
    expect(JSON.stringify(thrown)).not.toContain("sk-");
  }, 30_000);
});
