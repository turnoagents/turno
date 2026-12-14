import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { zipSync } from "fflate";
import {
  type CraftBinarySpec,
  type CraftPlatformKey,
  CraftToolError,
  type CraftToolName,
  createCraftToolsManager,
} from "../src/office/craft-tools.js";

const tempDirs: string[] = [];

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function makeTempDir(prefix = "turno-craft-test-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
});

function buildTarGz(
  entries: Array<{ name: string; content: Uint8Array }>,
): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const entry of entries) {
    const header = new Uint8Array(512);
    const nameBytes = new TextEncoder().encode(entry.name);
    header.set(nameBytes.subarray(0, 100), 0);
    header.set(new TextEncoder().encode("0000755\0"), 100);
    header.set(new TextEncoder().encode("0000000\0"), 108);
    header.set(new TextEncoder().encode("0000000\0"), 116);
    const sizeStr = `${entry.content.byteLength.toString(8).padStart(11, "0")}\0`;
    header.set(new TextEncoder().encode(sizeStr), 124);
    header.set(new TextEncoder().encode("00000000000\0"), 136);
    header.fill(0x20, 148, 156);
    header[156] = 0x30;
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i] ?? 0;
    const cksum = `${sum.toString(8).padStart(6, "0")}\0 `;
    header.set(new TextEncoder().encode(cksum), 148);
    blocks.push(header);

    const paddedLen = Math.ceil(entry.content.byteLength / 512) * 512;
    const body = new Uint8Array(paddedLen);
    body.set(entry.content, 0);
    blocks.push(body);
  }
  blocks.push(new Uint8Array(1024));
  const totalLen = blocks.reduce((acc, b) => acc + b.byteLength, 0);
  const tar = new Uint8Array(totalLen);
  let off = 0;
  for (const b of blocks) {
    tar.set(b, off);
    off += b.byteLength;
  }
  return new Uint8Array(gzipSync(tar));
}

function makeTestManifest(
  wordSpec: CraftBinarySpec,
  gridSpec: CraftBinarySpec,
): Record<CraftToolName, Record<CraftPlatformKey, CraftBinarySpec>> {
  return {
    "wordcraft-cli": {
      darwin: wordSpec,
      "linux-x64": wordSpec,
      "linux-arm64": wordSpec,
      "win32-x64": wordSpec,
    },
    "gridcraft-cli": {
      darwin: gridSpec,
      "linux-x64": gridSpec,
      "linux-arm64": gridSpec,
      "win32-x64": gridSpec,
    },
  };
}

describe("craft-tools (#76)", () => {
  test("refuses download when SHA256 does not match and leaves no binary behind", async () => {
    const dataDir = await makeTempDir();
    const fakeZip = zipSync({
      "wordcraft-cli-0.21.0/wordcraft-cli": new TextEncoder().encode(
        "#!/bin/sh\n",
      ),
    });
    const badSpec: CraftBinarySpec = {
      tool: "wordcraft-cli",
      repo: "storytold/wordcraft",
      tag: "v0.21.0",
      archiveName: "wordcraft.zip",
      sha256: "0".repeat(64),
      binaryEntry: "wordcraft-cli-0.21.0/wordcraft-cli",
    };

    const mgr = createCraftToolsManager({
      dataDir,
      manifest: makeTestManifest(badSpec, badSpec),
      fetchImpl: async () =>
        new Response(fakeZip as unknown as BodyInit, { status: 200 }),
    });

    await expect(mgr.ensureBinary("wordcraft-cli")).rejects.toMatchObject({
      name: "CraftToolError",
      code: "SHA_MISMATCH",
    });

    const target = mgr.binaryPathFor("wordcraft-cli");
    expect(target).toBeTruthy();
    if (target) {
      await expect(stat(target)).rejects.toThrow();
    }
  });

  test("extracts only expected binary from zip, deduplicates concurrent downloads, and marks executable", async () => {
    const dataDir = await makeTempDir();
    const binContent = new TextEncoder().encode("#!/bin/sh\necho ok\n");
    const archive = zipSync({
      "wordcraft-cli-0.21.0/wordcraft-cli": binContent,
      "wordcraft-cli-0.21.0/extra-unwanted.sh": new TextEncoder().encode(
        "evil",
      ),
    });
    const spec: CraftBinarySpec = {
      tool: "wordcraft-cli",
      repo: "storytold/wordcraft",
      tag: "v0.21.0",
      archiveName: "wordcraft.zip",
      sha256: sha256(archive),
      binaryEntry: "wordcraft-cli-0.21.0/wordcraft-cli",
    };

    let fetchCount = 0;
    const mgr = createCraftToolsManager({
      dataDir,
      manifest: makeTestManifest(spec, spec),
      fetchImpl: async () => {
        fetchCount += 1;
        await new Promise((r) => setTimeout(r, 30));
        return new Response(archive as unknown as BodyInit, { status: 200 });
      },
    });

    const [p1, p2] = await Promise.all([
      mgr.ensureBinary("wordcraft-cli"),
      mgr.ensureBinary("wordcraft-cli"),
    ]);

    expect(p1).toBe(p2);
    expect(fetchCount).toBe(1);
    const parentFiles = await readdir(join(p1, ".."));
    expect(parentFiles).toEqual(["wordcraft-cli"]);
  });

  test("extracts only the expected entry from a .tar.gz archive via ensureBinary", async () => {
    const dataDir = await makeTempDir();
    const expected = new TextEncoder().encode("ELF-BINARY-BYTES");
    const tgz = buildTarGz([
      { name: "pkg/README.md", content: new TextEncoder().encode("readme") },
      { name: "pkg/bin/wordcraft-cli", content: expected },
    ]);
    const spec: CraftBinarySpec = {
      tool: "wordcraft-cli",
      repo: "storytold/wordcraft",
      tag: "v0.21.0",
      archiveName: "wordcraft-linux.tar.gz",
      sha256: sha256(tgz),
      binaryEntry: "pkg/bin/wordcraft-cli",
    };

    const mgr = createCraftToolsManager({
      dataDir,
      platform: "linux",
      arch: "x64",
      manifest: makeTestManifest(spec, spec),
      fetchImpl: async () =>
        new Response(tgz as unknown as BodyInit, { status: 200 }),
    });

    const binPath = await mgr.ensureBinary("wordcraft-cli");
    const content = await readFile(binPath, "utf8");
    expect(content).toBe("ELF-BINARY-BYTES");
    expect(await readdir(join(binPath, ".."))).toEqual(["wordcraft-cli"]);
  });

  test("timeout kills process and child processes cleanly", async () => {
    const dataDir = await makeTempDir();
    const hangBin = new TextEncoder().encode("#!/bin/sh\nsleep 30 &\nwait\n");
    const archive = zipSync({ "w/wordcraft-cli": hangBin });
    const spec: CraftBinarySpec = {
      tool: "wordcraft-cli",
      repo: "storytold/wordcraft",
      tag: "v0.21.0",
      archiveName: "hang.zip",
      sha256: sha256(archive),
      binaryEntry: "w/wordcraft-cli",
    };

    const mgr = createCraftToolsManager({
      dataDir,
      timeoutMs: 250,
      manifest: makeTestManifest(spec, spec),
      fetchImpl: async () =>
        new Response(archive as unknown as BodyInit, { status: 200 }),
    });

    const started = Date.now();
    await expect(
      mgr.convertDocxToPdf(new Uint8Array([1, 2, 3])),
    ).rejects.toMatchObject({
      name: "CraftToolError",
      code: "TIMEOUT",
    });
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  test("filenames with spaces, quotes and semicolons never execute shell commands", async () => {
    const dataDir = await makeTempDir();
    const markerFile = join(dataDir, "pwned.txt");
    const fakeBin = new TextEncoder().encode(
      '#!/bin/sh\n# args: convert <in> <out>\nprintf "%%PDF-1.4\\n" > "$3"\n',
    );
    const archive = zipSync({ "wordcraft/wordcraft-cli": fakeBin });
    const spec: CraftBinarySpec = {
      tool: "wordcraft-cli",
      repo: "storytold/wordcraft",
      tag: "v0.21.0",
      archiveName: "wordcraft.zip",
      sha256: sha256(archive),
      binaryEntry: "wordcraft/wordcraft-cli",
    };

    const mgr = createCraftToolsManager({
      dataDir,
      manifest: makeTestManifest(spec, spec),
      fetchImpl: async () =>
        new Response(archive as unknown as BodyInit, { status: 200 }),
    });

    const hostileName = `relatorio 'q1' "final"; touch ${markerFile};.docx`;
    const pdf = await mgr.convertDocxToPdf(new Uint8Array([1, 2, 3, 4]), {
      fileName: hostileName,
    });

    expect(new TextDecoder().decode(pdf)).toContain("%PDF-1.4");
    await expect(stat(markerFile)).rejects.toThrow();
  });

  test("enforces input and output size caps", async () => {
    const dataDir = await makeTempDir();
    const bigOutBin = new TextEncoder().encode(
      '#!/bin/sh\nhead -c 2048 /dev/zero > "$3"\n',
    );
    const archive = zipSync({ "w/wordcraft-cli": bigOutBin });
    const spec: CraftBinarySpec = {
      tool: "wordcraft-cli",
      repo: "storytold/wordcraft",
      tag: "v0.21.0",
      archiveName: "w.zip",
      sha256: sha256(archive),
      binaryEntry: "w/wordcraft-cli",
    };

    const mgr = createCraftToolsManager({
      dataDir,
      maxInputBytes: 100,
      maxOutputBytes: 512,
      manifest: makeTestManifest(spec, spec),
      fetchImpl: async () =>
        new Response(archive as unknown as BodyInit, { status: 200 }),
    });

    await expect(
      mgr.convertDocxToPdf(new Uint8Array(101)),
    ).rejects.toMatchObject({
      name: "CraftToolError",
      code: "INPUT_TOO_LARGE",
    });

    await expect(
      mgr.convertDocxToPdf(new Uint8Array(10)),
    ).rejects.toMatchObject({
      name: "CraftToolError",
      code: "OUTPUT_TOO_LARGE",
    });
  });

  test("returns UNAVAILABLE when offline and UNSUPPORTED_PLATFORM on unknown platform", async () => {
    const dataDir = await makeTempDir();
    const offlineMgr = createCraftToolsManager({
      dataDir,
      fetchImpl: async () => {
        throw new Error("ENOTFOUND github.com");
      },
    });
    await expect(
      offlineMgr.convertDocxToPdf(new Uint8Array([1, 2, 3])),
    ).rejects.toMatchObject({
      name: "CraftToolError",
      code: "UNAVAILABLE",
    });

    const unsupportedMgr = createCraftToolsManager({
      dataDir,
      platform: "freebsd" as NodeJS.Platform,
      arch: "mips",
    });
    await expect(
      unsupportedMgr.ensureBinary("wordcraft-cli"),
    ).rejects.toBeInstanceOf(CraftToolError);
    await expect(
      unsupportedMgr.ensureBinary("wordcraft-cli"),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_PLATFORM" });
  });

  test("converts xlsx to pdf via gridcraft-cli -> html -> wordcraft-cli passing --sheet", async () => {
    const dataDir = await makeTempDir();
    const argsLog = join(dataDir, "grid-args.txt");
    const fakeGrid = new TextEncoder().encode(
      `#!/bin/sh\nprintf "%s\\n" "$@" > "${argsLog}"\nprintf "<table><tr><td>OK</td></tr></table>" > "$3"\n`,
    );
    const fakeWord = new TextEncoder().encode(
      '#!/bin/sh\nprintf "%%PDF-1.4\\n%%sheet-ok\\n" > "$3"\n',
    );
    const gridZip = zipSync({ "g/gridcraft-cli": fakeGrid });
    const wordZip = zipSync({ "w/wordcraft-cli": fakeWord });
    const gridSpec: CraftBinarySpec = {
      tool: "gridcraft-cli",
      repo: "storytold/gridcraft",
      tag: "v0.20.0",
      archiveName: "grid.zip",
      sha256: sha256(gridZip),
      binaryEntry: "g/gridcraft-cli",
    };
    const wordSpec: CraftBinarySpec = {
      tool: "wordcraft-cli",
      repo: "storytold/wordcraft",
      tag: "v0.21.0",
      archiveName: "word.zip",
      sha256: sha256(wordZip),
      binaryEntry: "w/wordcraft-cli",
    };

    await mkdir(dataDir, { recursive: true });
    const mgr = createCraftToolsManager({
      dataDir,
      manifest: makeTestManifest(wordSpec, gridSpec),
      fetchImpl: async (url) => {
        const bytes = String(url).includes("grid.zip") ? gridZip : wordZip;
        return new Response(bytes as unknown as BodyInit, { status: 200 });
      },
    });

    const pdf = await mgr.convertXlsxToPdf(new Uint8Array([80, 75, 3, 4]), {
      fileName: "orcamento.xlsx",
      sheetName: "Custos Q1",
    });
    expect(new TextDecoder().decode(pdf)).toContain("%PDF-1.4");
    const loggedArgs = await Bun.file(argsLog).text();
    expect(loggedArgs).toContain("--sheet\nCustos Q1");
  });
});
