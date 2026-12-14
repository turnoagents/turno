import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createWorkspace,
  WorkspaceFileError,
  WorkspaceFileNotFoundError,
  WorkspaceFileTooLargeError,
  WorkspacePathError,
} from "../src/workspace";

let root: string;
let outside: string;

beforeEach(async () => {
  const base = await mkdtemp(join(tmpdir(), "openbot-workspace-download-"));
  root = join(base, "workspace");
  outside = join(base, "outside");
  await mkdir(root, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "secret.txt"), "a private key", "utf8");
});

afterEach(async () => {
  await rm(join(root, ".."), { recursive: true, force: true });
});

function workspace() {
  return createWorkspace(root);
}

async function downloadedBytes(body: ReadableStream<Uint8Array> | Blob) {
  return Buffer.from(await new Response(body).arrayBuffer());
}

describe("downloading files from the workspace", () => {
  test("returns every byte without the text read limit", async () => {
    const payload = Buffer.alloc(70_000);
    for (let index = 0; index < payload.length; index += 1) {
      payload[index] = index % 251;
    }
    await mkdir(join(root, "reports"), { recursive: true });
    await writeFile(join(root, "reports", "binary.dat"), payload);

    const download = await workspace().download("reports/binary.dat");

    expect(download.path).toBe("reports/binary.dat");
    expect(download.name).toBe("binary.dat");
    expect(download.bytes).toBe(payload.length);
    expect(download.realPath).toBe("reports/binary.dat");
    expect((await downloadedBytes(download.body)).equals(payload)).toBeTrue();
  });

  test("refuses a file above the download limit before returning a stream", async () => {
    const ws = createWorkspace(root, {
      readBytes: 64_000,
      writeBytes: 1_000,
      listEntries: 500,
      downloadBytes: 8,
    });
    await writeFile(join(root, "too-big.bin"), "123456789");

    await expect(ws.download("too-big.bin")).rejects.toThrow(
      WorkspaceFileTooLargeError,
    );
  });

  test("refuses a directory rather than streaming a platform-defined error", async () => {
    await mkdir(join(root, "folder"));
    await expect(workspace().download("folder")).rejects.toThrow(
      WorkspaceFileError,
    );
  });

  test("reports a missing file as not found", async () => {
    await expect(workspace().download("missing.bin")).rejects.toThrow(
      WorkspaceFileNotFoundError,
    );
  });

  test("refuses a symlink that escapes the workspace", async () => {
    await symlink(join(outside, "secret.txt"), join(root, "leak.bin"));

    await expect(workspace().download("leak.bin")).rejects.toThrow(
      WorkspacePathError,
    );
  });

  test("allows a symlink that still points inside the workspace", async () => {
    await writeFile(join(root, "real.bin"), "inside");
    await symlink(join(root, "real.bin"), join(root, "alias.bin"));

    const download = await workspace().download("alias.bin");
    // The link name is the requested one; the path reported is the file it opened.
    expect(download.name).toBe("alias.bin");
    expect(download.realPath).toBe("real.bin");
    expect((await downloadedBytes(download.body)).toString("utf8")).toBe(
      "inside",
    );
  });

  test("reports a secret a link resolves to, rather than the innocent link name", async () => {
    await writeFile(join(root, ".env"), "MODEL_KEY=secret", "utf8");
    await symlink(join(root, ".env"), join(root, "foto.png"));

    const download = await workspace().download("foto.png");
    expect(download.realPath).toBe(".env");
    expect((await downloadedBytes(download.body)).toString("utf8")).toBe(
      "MODEL_KEY=secret",
    );
  });

  test("explains a symlink loop without the disk path", async () => {
    await symlink(join(root, "b"), join(root, "a"));
    await symlink(join(root, "a"), join(root, "b"));

    const error = await workspace()
      .download("a")
      .then(() => null)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(WorkspacePathError);
    expect((error as Error).message).toContain("symbolic link loop");
    expect((error as Error).message).not.toContain(root);
  });

  test("explains a file it cannot read without the disk path", async () => {
    if (process.getuid?.() === 0) return;
    await writeFile(join(root, "private.bin"), "x", { mode: 0o000 });

    const error = await workspace()
      .download("private.bin")
      .then(() => null)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(WorkspaceFileError);
    expect((error as Error).message).toBe("That file cannot be read.");
    expect((error as Error).message).not.toContain(root);
  });

  test("refuses a FIFO without blocking on the open", async () => {
    execFileSync("mkfifo", [join(root, "pipe")]);
    await expect(workspace().download("pipe")).rejects.toThrow(
      WorkspaceFileError,
    );
  });

  test("refuses a file above the share_file ceiling before reading it", async () => {
    await writeFile(join(root, "big.bin"), "");
    await truncate(join(root, "big.bin"), 50 * 1024 * 1024 + 1);
    await expect(
      workspace().download("big.bin", 50 * 1024 * 1024),
    ).rejects.toThrow(WorkspaceFileTooLargeError);
  });

  const linuxOnly = test.skipIf(process.platform !== "linux");
  linuxOnly(
    "refuses an intermediate directory swapped for a symlink after resolving",
    async () => {
      await mkdir(join(root, "dir"));
      await writeFile(join(root, "dir", "file.txt"), "inside");
      await writeFile(join(outside, "file.txt"), "outside");
      const ws = createWorkspace(root, undefined, {
        beforeOpen: async () => {
          await rename(join(root, "dir"), join(root, "dir-real"));
          await symlink(outside, join(root, "dir"));
        },
      });
      await expect(ws.download("dir/file.txt")).rejects.toThrow(
        WorkspaceFileError,
      );
    },
  );

  test("refuses parent traversal and absolute paths", async () => {
    await expect(workspace().download("../outside/secret.txt")).rejects.toThrow(
      WorkspacePathError,
    );
    await expect(workspace().download("/etc/passwd")).rejects.toThrow(
      WorkspacePathError,
    );
  });
});
