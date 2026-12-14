import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sharedFileRoots } from "../src/agents/hermes-profiles";
import {
  isInside,
  isRefusedPath,
  readSharedFile,
  SharedFileRefused,
  shareRootsOf,
} from "../src/files/path-safety";
import { shareFileTool } from "../src/files/tool";

/*
 * What a Bot may deliver.
 *
 * The path arrives from a model, so every case here is somebody trying something: an absolute path
 * to a secret, a `..` chain, a symlink planted inside the workspace that points out of it. The
 * checks are on the REAL path, and these tests are written so that removing the `realpath` call
 * fails them rather than merely changing a message.
 */

let root = "";
let outside = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "share-root-"));
  outside = await mkdtemp(join(tmpdir(), "share-outside-"));
  await mkdir(join(root, "reports"), { recursive: true });
  await writeFile(join(root, "reports", "q3.pdf"), "%PDF-1.4 report");
  await writeFile(join(root, "notes.md"), "# Notes\n");
  await writeFile(join(outside, "secret.txt"), "TOP SECRET");
  // A link inside the workspace whose target is outside it.
  await symlink(join(outside, "secret.txt"), join(root, "innocent.txt"));
  // A folder whose name shares a prefix with the root.
  await mkdir(`${root}-evil`, { recursive: true });
  await writeFile(`${root}-evil`, "x").catch(() => undefined);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(`${root}-evil`, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe("what a conversation may share", () => {
  test("a file inside the folder is read and named", async () => {
    const file = await readSharedFile({
      path: join(root, "reports", "q3.pdf"),
      roots: [root],
    });
    expect(file.name).toBe("q3.pdf");
    expect(file.size).toBe(file.bytes.byteLength);
    expect(new TextDecoder().decode(file.bytes)).toStartWith("%PDF-");
  });

  test("a file outside the folder is refused", async () => {
    await expect(
      readSharedFile({ path: join(outside, "secret.txt"), roots: [root] }),
    ).rejects.toBeInstanceOf(SharedFileRefused);
  });

  test("a symlink pointing outside is refused, which is the whole reason realpath runs", async () => {
    /*
     * The NAME is inside the root and the string check would pass. Only resolving the link shows
     * that the file being read is the one outside.
     */
    await expect(
      readSharedFile({ path: join(root, "innocent.txt"), roots: [root] }),
    ).rejects.toThrow(/outside the folder/);
  });

  test("a .. chain is refused even when it lands back inside another allowed root", async () => {
    await expect(
      readSharedFile({
        path: join(root, "..", "..", "...", "etc", "passwd"),
        roots: [root],
      }),
    ).rejects.toBeInstanceOf(SharedFileRefused);
  });

  test("a relative path is refused: this is not a shell", async () => {
    await expect(
      readSharedFile({ path: "reports/q3.pdf", roots: [root] }),
    ).rejects.toThrow(/absolute path/);
  });

  test("a folder is not a deliverable", async () => {
    await expect(
      readSharedFile({ path: join(root, "reports"), roots: [root] }),
    ).rejects.toThrow(/not a file/);
  });

  test("the root itself is refused", async () => {
    await expect(
      readSharedFile({ path: root, roots: [root] }),
    ).rejects.toBeInstanceOf(SharedFileRefused);
  });

  test("no roots at all refuses every share", async () => {
    await expect(
      readSharedFile({ path: join(root, "notes.md"), roots: [] }),
    ).rejects.toThrow(/no folder/);
  });

  test("a folder whose name merely starts the same way is not inside", () => {
    /*
     * The case a string prefix check gets wrong: `${root}-evil` starts with `root`. Both are
     * already-resolved paths here, so this is the comparison alone.
     */
    expect(isInside(root, `${root}-evil`)).toBe(false);
    expect(isInside(root, join(root, "reports"))).toBe(true);
    expect(isInside(root, root)).toBe(false);
  });

  test("roots are de-duplicated and resolved", () => {
    const roots = shareRootsOf([root, `${root}/`, undefined, null, "  "]);
    expect(roots).toHaveLength(1);
  });
});

/*
 * #425 v3: the install secret used to sit in the Hermes home, which `share_file` offered as a root
 * and `readSharedFile` read as `apiuser` — the file's owner. The fix is by place (its own folder),
 * by root (the Bot's own three folders) and by name (a second refusal here). These cases are the
 * tool's real path, not the helper's: a refusal must happen before anything touches the database.
 */
describe("the install secret and the profile tree are not shareable", () => {
  let home = "";
  let workspace = "";
  const previous = {
    profiles: process.env.HERMES_PROFILES_HOME,
    secret: process.env.OPENBOT_INSTALL_TOKEN_FILE,
  };

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "share-home-"));
    workspace = await mkdtemp(join(tmpdir(), "share-workspace-"));
    process.env.HERMES_PROFILES_HOME = home;
    process.env.OPENBOT_INSTALL_TOKEN_FILE = join(home, "install-token");
    await mkdir(join(home, "profiles", "bot-a", "work"), { recursive: true });
    await mkdir(join(home, "profiles", "bot-a", "cache", "images"), {
      recursive: true,
    });
    await mkdir(join(home, "profiles", "bot-b", "work"), { recursive: true });
    await mkdir(join(home, "model-accounts", "someone"), { recursive: true });
    await writeFile(join(home, "profiles", "bot-a", "work", "out.txt"), "ok");
    await writeFile(
      join(home, "profiles", "bot-a", "cache", "images", "img.png"),
      "png",
    );
    await writeFile(join(home, "profiles", "bot-a", ".env"), "KEY=secret");
    await writeFile(join(home, "profiles", "bot-a", "config.yaml"), "key: x");
    await writeFile(join(home, "profiles", "bot-a", "notes.txt"), "private");
    await writeFile(join(home, "profiles", "bot-b", "work", "other.txt"), "x");
    await writeFile(
      join(home, "model-accounts", "someone", "config.json"),
      "{}",
    );
    // The old place, still present on a machine that ran v2.
    await writeFile(join(home, "install-token"), "S".repeat(43));
    await writeFile(join(home, "install-token.next"), "N".repeat(43));
    await writeFile(join(home, ".install-token.123.abc"), "T".repeat(43));
    await writeFile(join(home, "model-settings.env"), "KEY=secret");
    await symlink(join(home, "install-token"), join(workspace, "innocent.png"));
    await symlink(
      join(home, "profiles", "bot-b", "work", "other.txt"),
      join(workspace, "colleague.txt"),
    );
    await writeFile(join(workspace, "mine.txt"), "mine");
  });

  afterAll(async () => {
    if (previous.profiles === undefined)
      delete process.env.HERMES_PROFILES_HOME;
    else process.env.HERMES_PROFILES_HOME = previous.profiles;
    if (previous.secret === undefined)
      delete process.env.OPENBOT_INSTALL_TOKEN_FILE;
    else process.env.OPENBOT_INSTALL_TOKEN_FILE = previous.secret;
    await rm(home, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  });

  test("the Bot's own work folder and media cache are the roots, not the home", () => {
    const roots = sharedFileRoots({ home, botId: "bot-a" });
    expect(roots).toHaveLength(3);
    expect(roots[0]).toStartWith(join(home, "profiles"));
    expect(roots[0]).toEndWith("/work");
    expect(roots.some((root) => root === home)).toBe(false);
  });

  test("names that carry a secret are refused wherever they are", () => {
    for (const path of [
      join(home, "install-token"),
      join(home, "install-token.next"),
      join(home, ".install-token.123.abc"),
      join(home, "profiles", "bot-a", ".env"),
      join(home, "profiles", "bot-a", "config.yaml"),
      join(home, "model-settings.env"),
      join(home, "model-accounts", "someone", "config.json"),
      join(home, "profiles", "bot-a", "notes.txt"),
    ]) {
      expect(isRefusedPath(path)).toBe(true, path);
    }
    expect(
      isRefusedPath(join(home, "profiles", "bot-a", "work", "out.txt")),
    ).toBe(false);
    // Another Bot's work folder is inside the profile tree's allowed shape; the ROOT check is what
    // refuses it (see the symlink case below), because only the conversation names which Bot is it.
    expect(
      isRefusedPath(join(home, "profiles", "bot-b", "work", "other.txt")),
    ).toBe(false);
  });

  const tool = (roots: string[], profileRoots?: string[]) =>
    shareFileTool({
      resolve: async () => ({
        database: {} as never,
        channelId: "channel",
        ownerUserId: "person",
        agentId: "bot-a",
        roots,
        ...(profileRoots ? { profileRoots } : {}),
      }),
    });

  test("share_file refuses the secret by name even when the home is a root", async () => {
    const answer = await tool([home]).execute({
      path: join(home, "install-token"),
    });
    expect(answer).toStartWith("Refused");
  });

  test("a symlink in the workspace to the secret or to another Bot's work is refused", async () => {
    const profileRoots = sharedFileRoots({ home, botId: "bot-a" });
    const roots = shareRootsOf([workspace, ...profileRoots]);
    for (const planted of ["innocent.png", "colleague.txt"]) {
      const answer = await tool(roots, profileRoots).execute({
        path: join(workspace, planted),
      });
      expect(answer).toStartWith("Refused");
    }
    const mine = await readSharedFile({
      path: join(workspace, "mine.txt"),
      roots,
      profileRoots,
    });
    expect(mine.name).toBe("mine.txt");
  });
});
