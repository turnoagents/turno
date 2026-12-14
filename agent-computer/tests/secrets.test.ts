import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmod,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSecretFiles,
  SecretPathError,
  startSecretSweep,
} from "../src/secrets";

/**
 * The file a command reads, on the computer that runs it.
 *
 * What is being pinned is the shape of the folder and the lifetime of what is inside it, because both
 * are the reason the design works: a directory the Bot cannot reach with `/files/list`, plain files
 * with no group or other permission, and a sweep that leaves nothing behind when a server dies.
 */
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "secret-files-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the secret file", () => {
  test("is written under the secret's own id, with the variable's name, and answers its path", async () => {
    const files = createSecretFiles(root);
    const { path } = await files.put({
      id: "secret-1",
      name: "STRIPE_API_KEY",
      value: "sk-live-value",
      expiresAt: Date.now() + 60_000,
    });
    expect(path).toBe(join(root, "secret-1", "STRIPE_API_KEY"));
    expect(await readFile(path, "utf8")).toBe("sk-live-value");
  });

  test("the folder is 0700 and the file 0600", async () => {
    const files = createSecretFiles(root);
    const { path } = await files.put({
      id: "secret-1",
      name: "TOKEN",
      value: "value",
      expiresAt: Date.now() + 60_000,
    });
    if (process.platform === "win32") return;
    expect((await stat(join(root, "secret-1"))).mode & 0o777).toBe(0o700);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  test("an id that is not a plain segment is refused, so it cannot walk out of the root", async () => {
    const files = createSecretFiles(root);
    for (const id of ["..", "../etc", "a/b", "", "a".repeat(65)]) {
      await expect(
        files.put({ id, name: "TOKEN", value: "v", expiresAt: Date.now() }),
      ).rejects.toBeInstanceOf(SecretPathError);
      await expect(files.remove(id)).rejects.toBeInstanceOf(SecretPathError);
    }
  });

  test("a name that is not a variable name is refused", async () => {
    const files = createSecretFiles(root);
    for (const name of ["lower", "1LEADING", "WITH-DASH", "", "A".repeat(65)]) {
      await expect(
        files.put({ id: "secret-1", name, value: "v", expiresAt: Date.now() }),
      ).rejects.toBeInstanceOf(SecretPathError);
    }
  });

  test("removing takes the value and its expiry together", async () => {
    const files = createSecretFiles(root);
    await files.put({
      id: "secret-1",
      name: "TOKEN",
      value: "v",
      expiresAt: Date.now() + 60_000,
    });
    expect(await files.remove("secret-1")).toBe(true);
    expect(await readdir(root)).toEqual([]);
  });
});

describe("the sweep", () => {
  test("keeps a live secret and removes an expired one", async () => {
    const files = createSecretFiles(root);
    await files.put({
      id: "live",
      name: "TOKEN",
      value: "v",
      expiresAt: Date.now() + 60_000,
    });
    await files.put({
      id: "dead",
      name: "TOKEN",
      value: "v",
      expiresAt: Date.now() - 1_000,
    });
    const removed = await files.sweep();
    expect(removed).toEqual(["dead"]);
    expect(await readdir(root)).toEqual(["live"]);
  });

  test("a folder with no expiry beside it counts as expired", async () => {
    // A server that died mid-write leaves a value and no `.expires`; that is not one to keep.
    await chmod(root, 0o700);
    await writeFile(join(root, "half"), "value");
    const files = createSecretFiles(root);
    expect(await files.sweep()).toEqual(["half"]);
  });

  test("a sweep over a root that does not exist is not an error", async () => {
    const files = createSecretFiles(join(root, "missing"));
    expect(await files.sweep()).toEqual([]);
  });

  test("the timer removes an expired secret without anyone calling sweep", async () => {
    const files = createSecretFiles(root);
    await files.put({
      id: "dead",
      name: "TOKEN",
      value: "v",
      expiresAt: Date.now() - 1_000,
    });
    const stop = startSecretSweep(files, 10);
    try {
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        if ((await readdir(root)).length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(await readdir(root)).toEqual([]);
    } finally {
      stop();
    }
  });
});
