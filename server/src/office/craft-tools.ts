import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { unzipSync } from "fflate";
import { MAX_OFFICE_FILE_BYTES } from "../../../shared/office.js";

export type CraftToolName = "wordcraft-cli" | "gridcraft-cli";
export type CraftPlatformKey =
  | "darwin"
  | "linux-x64"
  | "linux-arm64"
  | "win32-x64";

export interface CraftBinarySpec {
  tool: CraftToolName;
  repo: string;
  tag: string;
  archiveName: string;
  sha256: string;
  binaryEntry: string;
  binarySha256?: string;
}

const CRAFT_TOOLS_MANIFEST: Record<
  CraftToolName,
  Record<CraftPlatformKey, CraftBinarySpec>
> = {
  "wordcraft-cli": {
    darwin: {
      tool: "wordcraft-cli",
      repo: "storytold/wordcraft",
      tag: "v0.21.0",
      archiveName: "wordcraft-cli-0.21.0-macos-universal.zip",
      sha256:
        "10affbdc798ba17bd5d136422ac94d460fe006fa738412f2d0fcc76b387dcfd0",
      binaryEntry: "wordcraft-cli-0.21.0-macos-universal/wordcraft-cli",
    },
    "linux-x64": {
      tool: "wordcraft-cli",
      repo: "storytold/wordcraft",
      tag: "v0.21.0",
      archiveName: "wordcraft-cli-0.21.0-linux-x86_64.tar.gz",
      sha256:
        "c2528a92a18eed37bd19439323cf86fb67d05088b5c9ef925a5105c2e9b5dde7",
      binaryEntry: "wordcraft-cli-0.21.0-linux-x86_64/bin/wordcraft-cli",
    },
    "linux-arm64": {
      tool: "wordcraft-cli",
      repo: "storytold/wordcraft",
      tag: "v0.21.0",
      archiveName: "wordcraft-cli-0.21.0-linux-aarch64.tar.gz",
      sha256:
        "ccc5fe7b0b705c13dd7ab136f16a62689f58a7abbd85f3f98da9735488b3b0be",
      binaryEntry: "wordcraft-cli-0.21.0-linux-aarch64/bin/wordcraft-cli",
    },
    "win32-x64": {
      tool: "wordcraft-cli",
      repo: "storytold/wordcraft",
      tag: "v0.21.0",
      archiveName: "wordcraft-cli-0.21.0-windows-x64-portable.zip",
      sha256:
        "84a967c288c661a6ed08575501e33608cc975da788725a1a3fce170a714b66e0",
      binaryEntry:
        "wordcraft-cli-0.21.0-windows-x64-portable/wordcraft-cli.exe",
    },
  },
  "gridcraft-cli": {
    darwin: {
      tool: "gridcraft-cli",
      repo: "storytold/gridcraft",
      tag: "v0.20.0",
      archiveName: "gridcraft-cli-0.20.0-macos-universal.zip",
      sha256:
        "bc35bdc767ee4e058688d4c96b70946163bfb2ed5aea009af6d9521d2b14f9cd",
      binaryEntry: "gridcraft-cli-0.20.0-macos-universal/gridcraft-cli",
    },
    "linux-x64": {
      tool: "gridcraft-cli",
      repo: "storytold/gridcraft",
      tag: "v0.20.0",
      archiveName: "gridcraft-cli-0.20.0-linux-x86_64.tar.gz",
      sha256:
        "c990bb81168d50382ac5194b09cb93db4cd37a21ccd517c190f5557f57233165",
      binaryEntry: "gridcraft-cli-0.20.0-linux-x86_64/bin/gridcraft-cli",
    },
    "linux-arm64": {
      tool: "gridcraft-cli",
      repo: "storytold/gridcraft",
      tag: "v0.20.0",
      archiveName: "gridcraft-cli-0.20.0-linux-aarch64.tar.gz",
      sha256:
        "34afda8d11522185d13c54e2ca9d6d7d28d54be5c1e1894ab90fd928c36bcf53",
      binaryEntry: "gridcraft-cli-0.20.0-linux-aarch64/bin/gridcraft-cli",
    },
    "win32-x64": {
      tool: "gridcraft-cli",
      repo: "storytold/gridcraft",
      tag: "v0.20.0",
      archiveName: "gridcraft-cli-0.20.0-windows-x64-portable.zip",
      sha256:
        "947fc02b71b3b9a7ee69fa4e3f3c769427349f2e2da588a2c06bf471021563ca",
      binaryEntry:
        "gridcraft-cli-0.20.0-windows-x64-portable/gridcraft-cli.exe",
    },
  },
};

const DEFAULT_CRAFT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_PDF_OUTPUT_BYTES = 50 * 1024 * 1024;
const MAX_ARCHIVE_DOWNLOAD_BYTES = 150 * 1024 * 1024;

export type CraftToolErrorCode =
  | "UNSUPPORTED_PLATFORM"
  | "UNAVAILABLE"
  | "SHA_MISMATCH"
  | "EXTRACT_FAILED"
  | "INPUT_TOO_LARGE"
  | "OUTPUT_TOO_LARGE"
  | "TIMEOUT"
  | "CONVERSION_FAILED";

export class CraftToolError extends Error {
  readonly code: CraftToolErrorCode;

  constructor(code: CraftToolErrorCode, message: string) {
    super(message);
    this.name = "CraftToolError";
    this.code = code;
  }
}

function resolveCraftPlatformKey(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): CraftPlatformKey | null {
  if (platform === "darwin") return "darwin";
  if (platform === "linux" && arch === "x64") return "linux-x64";
  if (platform === "linux" && arch === "arm64") return "linux-arm64";
  if (platform === "win32" && arch === "x64") return "win32-x64";
  return null;
}

function craftDownloadUrl(spec: CraftBinarySpec): string {
  return `https://github.com/${spec.repo}/releases/download/${spec.tag}/${spec.archiveName}`;
}

function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * Extracts a single named regular file from a `.tar.gz` archive without invoking a shell
 * or writing any other entry to disk.
 */
function extractSingleEntryFromTarGz(
  archiveBytes: Uint8Array,
  expectedEntry: string,
): Uint8Array {
  const tarBytes = gunzipSync(archiveBytes);
  const normalizedTarget = expectedEntry.replace(/^\.?\//, "");
  let offset = 0;

  while (offset + 512 <= tarBytes.length) {
    const header = tarBytes.subarray(offset, offset + 512);
    // Two consecutive zero blocks mark end-of-archive.
    if (header.every((byte) => byte === 0)) break;

    const rawName = readNullTerminatedAscii(header.subarray(0, 100));
    const rawPrefix = readNullTerminatedAscii(header.subarray(345, 500));
    const fullName = (rawPrefix ? `${rawPrefix}/${rawName}` : rawName).replace(
      /^\.?\//,
      "",
    );
    const sizeOctal = readNullTerminatedAscii(header.subarray(124, 136)).trim();
    const fileSize = sizeOctal ? Number.parseInt(sizeOctal, 8) : 0;
    const typeFlag = header[156];

    offset += 512;
    if (!Number.isFinite(fileSize) || fileSize < 0) {
      throw new CraftToolError(
        "EXTRACT_FAILED",
        "Corrupted tar archive header.",
      );
    }

    const isRegularFile = typeFlag === 0 || typeFlag === 0x30; // '\0' or '0'
    if (isRegularFile && fullName === normalizedTarget) {
      if (offset + fileSize > tarBytes.length) {
        throw new CraftToolError(
          "EXTRACT_FAILED",
          "Truncated tar entry for expected binary.",
        );
      }
      return new Uint8Array(tarBytes.subarray(offset, offset + fileSize));
    }

    const paddedSize = Math.ceil(fileSize / 512) * 512;
    offset += paddedSize;
  }

  throw new CraftToolError(
    "EXTRACT_FAILED",
    `Expected binary "${expectedEntry}" not found in tar.gz archive.`,
  );
}

function readNullTerminatedAscii(bytes: Uint8Array): string {
  const zeroIdx = bytes.indexOf(0);
  const slice = zeroIdx >= 0 ? bytes.subarray(0, zeroIdx) : bytes;
  return new TextDecoder("ascii").decode(slice);
}

function extractExpectedBinary(
  archiveBytes: Uint8Array,
  spec: CraftBinarySpec,
): Uint8Array {
  if (spec.archiveName.endsWith(".zip")) {
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(archiveBytes, {
        filter(file) {
          return file.name.replace(/^\.?\//, "") === spec.binaryEntry;
        },
      });
    } catch (err) {
      throw new CraftToolError(
        "EXTRACT_FAILED",
        `Failed to read zip archive: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const found = entries[spec.binaryEntry] ?? entries[`./${spec.binaryEntry}`];
    if (!found || found.byteLength === 0) {
      throw new CraftToolError(
        "EXTRACT_FAILED",
        `Expected binary "${spec.binaryEntry}" not found in zip archive.`,
      );
    }
    return found;
  }

  if (spec.archiveName.endsWith(".tar.gz")) {
    return extractSingleEntryFromTarGz(archiveBytes, spec.binaryEntry);
  }

  throw new CraftToolError(
    "EXTRACT_FAILED",
    `Unsupported archive format: ${spec.archiveName}`,
  );
}

export interface RunToolOptions {
  cwd?: string;
  timeoutMs?: number;
  platform?: NodeJS.Platform;
  spawnImpl?: typeof spawn;
}

export interface RunToolResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * Kills a process and its entire child tree. On Windows uses `taskkill /T /F /PID`;
 * on POSIX signals the detached process group `-pid`.
 */
function killProcessTree(
  pid: number | undefined,
  platform: NodeJS.Platform = process.platform,
  spawnImpl: typeof spawn = spawn,
): void {
  if (!pid) return;
  if (platform === "win32") {
    try {
      const killer = spawnImpl("taskkill", ["/T", "/F", "/PID", String(pid)], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.unref?.();
    } catch {
      // Process may have already exited.
    }
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Process group may have already exited.
  }
}

/**
 * Executes a binary directly with an argument array (`shell: false`), enforcing a hard
 * timeout that kills the entire process group (process + children).
 */
async function runToolProcess(
  executable: string,
  args: string[],
  options: RunToolOptions = {},
): Promise<RunToolResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CRAFT_TIMEOUT_MS;
  const targetPlatform = options.platform ?? process.platform;
  const spawnFn = options.spawnImpl ?? spawn;
  const detached = targetPlatform !== "win32";

  return new Promise<RunToolResult>((resolve, reject) => {
    const child = spawnFn(executable, args, {
      cwd: options.cwd,
      shell: false,
      detached,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const killTree = () => {
      killProcessTree(child.pid, targetPlatform, spawnFn);
      try {
        child.kill("SIGKILL");
      } catch {
        // Already exited.
      }
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killTree();
      reject(
        new CraftToolError(
          "TIMEOUT",
          `PDF conversion timed out after ${timeoutMs}ms.`,
        ),
      );
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new CraftToolError(
          "UNAVAILABLE",
          `Failed to execute ${executable}: ${err.message}`,
        ),
      );
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

export interface CraftToolsManagerOptions {
  dataDir?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  timeoutMs?: number;
  maxInputBytes?: number;
  maxOutputBytes?: number;
  fetchImpl?: typeof fetch;
  spawnImpl?: typeof spawn;
  manifest?: Record<CraftToolName, Record<CraftPlatformKey, CraftBinarySpec>>;
}

export interface CraftToolsManager {
  ensureBinary(tool: CraftToolName): Promise<string>;
  binaryPathFor(tool: CraftToolName): string | null;
  convertDocxToPdf(
    docxBuffer: Uint8Array,
    options?: { fileName?: string },
  ): Promise<Uint8Array>;
  convertXlsxToPdf(
    xlsxBuffer: Uint8Array,
    options?: { fileName?: string; sheetName?: string },
  ): Promise<Uint8Array>;
}

function defaultCraftDataDir(): string {
  const base =
    process.env.OPENBOT_DATA_DIR?.trim() || join(homedir(), ".openbot");
  return join(base, "office-craft-tools");
}

function safeTempBaseName(
  fileName: string | undefined,
  fallback: string,
): string {
  if (!fileName) return fallback;
  // Strip path separators and control chars; keep spaces/quotes/semicolons safe because
  // we NEVER pass filenames through a shell.
  const base = fileName
    .replace(/[\\/]/g, "_")
    .replace(/[\0\r\n]/g, "")
    .trim();
  if (!base || base === "." || base === "..") return fallback;
  return base.slice(0, 120);
}

export function createCraftToolsManager(
  options: CraftToolsManagerOptions = {},
): CraftToolsManager {
  const dataDir = options.dataDir ?? defaultCraftDataDir();
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CRAFT_TIMEOUT_MS;
  const maxInputBytes = options.maxInputBytes ?? MAX_OFFICE_FILE_BYTES;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_PDF_OUTPUT_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;
  const spawnImpl = options.spawnImpl;
  const manifest = options.manifest ?? CRAFT_TOOLS_MANIFEST;

  const inflightDownloads = new Map<string, Promise<string>>();

  function getSpec(tool: CraftToolName): CraftBinarySpec {
    const key = resolveCraftPlatformKey(platform, arch);
    if (!key) {
      throw new CraftToolError(
        "UNSUPPORTED_PLATFORM",
        `Unsupported platform for PDF export: ${platform}/${arch}`,
      );
    }
    return manifest[tool][key];
  }

  function binaryPathFor(tool: CraftToolName): string | null {
    const key = resolveCraftPlatformKey(platform, arch);
    if (!key) return null;
    const spec = manifest[tool][key];
    const ext = platform === "win32" ? ".exe" : "";
    return join(dataDir, tool, `${spec.tag}-${key}`, `${tool}${ext}`);
  }

  function checksumPathFor(tool: CraftToolName, spec: CraftBinarySpec): string {
    const key = resolveCraftPlatformKey(platform, arch) ?? "unknown";
    return join(dataDir, tool, `${spec.tag}-${key}.sha256`);
  }

  async function downloadAndInstall(
    tool: CraftToolName,
    spec: CraftBinarySpec,
    targetPath: string,
  ): Promise<string> {
    const url = craftDownloadUrl(spec);
    let response: Response;
    try {
      response = await fetchImpl(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new CraftToolError(
        "UNAVAILABLE",
        `Could not download ${tool} (${err instanceof Error ? err.message : String(err)}).`,
      );
    }

    if (!response.ok) {
      throw new CraftToolError(
        "UNAVAILABLE",
        `Download of ${tool} failed with HTTP ${response.status}.`,
      );
    }

    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (contentLength > MAX_ARCHIVE_DOWNLOAD_BYTES) {
      throw new CraftToolError(
        "UNAVAILABLE",
        `Archive for ${tool} exceeds maximum download size.`,
      );
    }

    const archiveBytes = new Uint8Array(await response.arrayBuffer());
    if (archiveBytes.byteLength > MAX_ARCHIVE_DOWNLOAD_BYTES) {
      throw new CraftToolError(
        "UNAVAILABLE",
        `Archive for ${tool} exceeds maximum download size.`,
      );
    }

    const actualSha = sha256Hex(archiveBytes);
    if (actualSha !== spec.sha256.toLowerCase()) {
      throw new CraftToolError(
        "SHA_MISMATCH",
        `SHA256 mismatch for ${spec.archiveName}: expected ${spec.sha256}, got ${actualSha}.`,
      );
    }

    const binaryBytes = extractExpectedBinary(archiveBytes, spec);
    const binarySha = sha256Hex(binaryBytes);
    if (spec.binarySha256 && binarySha !== spec.binarySha256.toLowerCase()) {
      throw new CraftToolError(
        "SHA_MISMATCH",
        `Binary SHA256 mismatch for ${tool}: expected ${spec.binarySha256}, got ${binarySha}.`,
      );
    }
    await mkdir(dirname(targetPath), { recursive: true });

    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(tmpPath, binaryBytes);
      if (platform !== "win32") {
        await chmod(tmpPath, 0o755);
      }
      await rename(tmpPath, targetPath);
      await writeFile(checksumPathFor(tool, spec), `${binarySha}\n`, "utf8");
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }

    return targetPath;
  }

  async function ensureBinary(tool: CraftToolName): Promise<string> {
    const spec = getSpec(tool);
    const targetPath = binaryPathFor(tool);
    if (!targetPath) {
      throw new CraftToolError(
        "UNSUPPORTED_PLATFORM",
        `Unsupported platform for PDF export: ${platform}/${arch}`,
      );
    }

    const checksumPath = checksumPathFor(tool, spec);
    try {
      const info = await stat(targetPath);
      if (info.isFile() && info.size > 0) {
        const expectedBinarySha =
          spec.binarySha256?.toLowerCase() ||
          (await readFile(checksumPath, "utf8").catch(() => ""))
            .trim()
            .toLowerCase();
        if (expectedBinarySha) {
          const cachedBytes = new Uint8Array(await readFile(targetPath));
          if (sha256Hex(cachedBytes) === expectedBinarySha) {
            return targetPath;
          }
        }
        // Cached binary is tampered or lacks a valid checksum: purge and re-download.
        await rm(targetPath, { force: true }).catch(() => {});
        await rm(checksumPath, { force: true }).catch(() => {});
      }
    } catch {
      // Not installed yet.
    }

    const lockKey = `${tool}:${spec.tag}:${platform}:${arch}`;
    const existing = inflightDownloads.get(lockKey);
    if (existing) return existing;

    const promise = downloadAndInstall(tool, spec, targetPath).finally(() => {
      inflightDownloads.delete(lockKey);
    });
    inflightDownloads.set(lockKey, promise);
    return promise;
  }

  function assertInputWithinBounds(buffer: Uint8Array): void {
    if (buffer.byteLength > maxInputBytes) {
      throw new CraftToolError(
        "INPUT_TOO_LARGE",
        `Input exceeds maximum size of ${maxInputBytes} bytes.`,
      );
    }
  }

  async function readOutputWithinBounds(
    outputPath: string,
  ): Promise<Uint8Array> {
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(outputPath);
    } catch {
      throw new CraftToolError(
        "CONVERSION_FAILED",
        "PDF converter did not produce an output file.",
      );
    }
    if (info.size > maxOutputBytes) {
      throw new CraftToolError(
        "OUTPUT_TOO_LARGE",
        `Generated PDF exceeds maximum size of ${maxOutputBytes} bytes.`,
      );
    }
    const bytes = new Uint8Array(await readFile(outputPath));
    if (bytes.byteLength === 0) {
      throw new CraftToolError("CONVERSION_FAILED", "Generated PDF is empty.");
    }
    return bytes;
  }

  async function convertDocxToPdf(
    docxBuffer: Uint8Array,
    opts: { fileName?: string } = {},
  ): Promise<Uint8Array> {
    assertInputWithinBounds(docxBuffer);
    const wordcraftBin = await ensureBinary("wordcraft-cli");
    const workDir = await mkdtemp(join(tmpdir(), "turno-office-pdf-"));

    try {
      const safeName = safeTempBaseName(opts.fileName, "document.docx");
      const inName = safeName.endsWith(".docx") ? safeName : `${safeName}.docx`;
      const inPath = join(workDir, inName);
      const outPath = join(workDir, "out.pdf");

      await writeFile(inPath, docxBuffer);
      const res = await runToolProcess(
        wordcraftBin,
        ["convert", inPath, outPath],
        { cwd: workDir, timeoutMs, platform, spawnImpl },
      );

      if (res.exitCode !== 0) {
        throw new CraftToolError(
          "CONVERSION_FAILED",
          `wordcraft-cli exited with code ${res.exitCode}: ${res.stderr.trim() || res.stdout.trim() || "conversion failed"}`,
        );
      }

      return await readOutputWithinBounds(outPath);
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function convertXlsxToPdf(
    xlsxBuffer: Uint8Array,
    opts: { fileName?: string; sheetName?: string } = {},
  ): Promise<Uint8Array> {
    assertInputWithinBounds(xlsxBuffer);
    const [gridcraftBin, wordcraftBin] = await Promise.all([
      ensureBinary("gridcraft-cli"),
      ensureBinary("wordcraft-cli"),
    ]);
    const workDir = await mkdtemp(join(tmpdir(), "turno-office-pdf-"));

    try {
      const safeName = safeTempBaseName(opts.fileName, "workbook.xlsx");
      const inName = safeName.endsWith(".xlsx") ? safeName : `${safeName}.xlsx`;
      const inPath = join(workDir, inName);
      const htmlPath = join(workDir, "sheet.html");
      const outPath = join(workDir, "out.pdf");

      await writeFile(inPath, xlsxBuffer);

      const gridArgs = ["convert", inPath, htmlPath];
      if (opts.sheetName?.trim()) {
        gridArgs.push("--sheet", opts.sheetName.trim());
      }

      const gridRes = await runToolProcess(gridcraftBin, gridArgs, {
        cwd: workDir,
        timeoutMs,
        platform,
        spawnImpl,
      });
      if (gridRes.exitCode !== 0) {
        throw new CraftToolError(
          "CONVERSION_FAILED",
          `gridcraft-cli exited with code ${gridRes.exitCode}: ${gridRes.stderr.trim() || gridRes.stdout.trim() || "conversion failed"}`,
        );
      }

      const htmlInfo = await stat(htmlPath).catch(() => null);
      if (!htmlInfo || htmlInfo.size > maxOutputBytes) {
        throw new CraftToolError(
          htmlInfo ? "OUTPUT_TOO_LARGE" : "CONVERSION_FAILED",
          htmlInfo
            ? "Intermediate HTML exceeds size limit."
            : "gridcraft-cli did not produce HTML output.",
        );
      }

      const wordRes = await runToolProcess(
        wordcraftBin,
        ["convert", htmlPath, outPath],
        { cwd: workDir, timeoutMs, platform, spawnImpl },
      );
      if (wordRes.exitCode !== 0) {
        throw new CraftToolError(
          "CONVERSION_FAILED",
          `wordcraft-cli exited with code ${wordRes.exitCode}: ${wordRes.stderr.trim() || wordRes.stdout.trim() || "conversion failed"}`,
        );
      }

      return await readOutputWithinBounds(outPath);
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  return {
    ensureBinary,
    binaryPathFor,
    convertDocxToPdf,
    convertXlsxToPdf,
  };
}
