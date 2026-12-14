/**
 * The staged package the import screen and the Vértice script hand to the server.
 *
 * THE SERVER NEVER ACCEPTS A PATH. The person's computer (or the deployment script) leaves a
 * `turno.bundle` under `<TURNO_IMPORT_STAGING_DIR>/<id>/` and sends only the id. This module turns
 * that id into a file inside the folder: a strict id alphabet, no `.` or `/`, and a `realpath`
 * check that the resolved file is still under the root. A symlink that points outside, an id with a
 * separator and a missing folder all fail closed.
 *
 * The default is `/tmp/turno-import` because that is where the VPS script can create a 0700 folder
 * the server also reads; a deployment that mounts a data volume sets `TURNO_IMPORT_STAGING_DIR`.
 */

import { readFile, realpath, rm, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { BundleError, type ImportBundle, readTurnoBundle } from "./bundle";

export const DEFAULT_IMPORT_STAGING_DIR = "/tmp/turno-import";
/** A package above this is refused before it is parsed into memory. */
export const DEFAULT_IMPORT_MAX_BYTES = 512 * 1024 * 1024;
/** No `.` at all, so `.` and `..` can never be an id; short enough for a folder name. */
export const STAGED_IMPORT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function importStagingDir(
  environment: Record<string, string | undefined> = process.env,
): string {
  return (
    environment.TURNO_IMPORT_STAGING_DIR?.trim() || DEFAULT_IMPORT_STAGING_DIR
  );
}

export function importMaxBytes(
  environment: Record<string, string | undefined> = process.env,
): number {
  const configured = Number(environment.TURNO_IMPORT_MAX_BYTES);
  return Number.isSafeInteger(configured) && configured > 0
    ? configured
    : DEFAULT_IMPORT_MAX_BYTES;
}

/**
 * Load one staged package. The id is the only thing the client chose; the folder is ours.
 *
 * `invalid_source` is a bad id or a path that escapes; `source_unavailable` means the folder or the
 * file is not there (or not readable); `invalid`/`unrecognized` come from the package reader.
 */
export async function readStagedBundle(
  id: string,
  stagingDir: string = importStagingDir(),
  maxBytes: number = importMaxBytes(),
): Promise<ImportBundle> {
  if (!STAGED_IMPORT_ID.test(id))
    throw new BundleError("invalid_source", "O id da importação não é válido.");
  let root: string;
  try {
    root = await realpath(stagingDir);
  } catch {
    throw new BundleError(
      "source_unavailable",
      "A pasta de importação não está pronta.",
    );
  }
  const candidate = join(root, id, "turno.bundle");
  let resolved: string;
  try {
    resolved = await realpath(candidate);
  } catch {
    throw new BundleError(
      "source_unavailable",
      "Esta importação não está pronta.",
    );
  }
  if (!resolved.startsWith(`${root}${sep}`))
    throw new BundleError(
      "invalid_source",
      "O pacote está fora da pasta de importação.",
    );
  const info = await stat(resolved).catch(() => null);
  if (!info?.isFile())
    throw new BundleError(
      "source_unavailable",
      "Esta importação não está pronta.",
    );
  if (info.size > maxBytes)
    throw new BundleError(
      "too_large",
      `O pacote tem ${info.size} bytes; o limite é ${maxBytes}.`,
    );
  let document: unknown;
  try {
    document = JSON.parse(await readFile(resolved, "utf8"));
  } catch {
    throw new BundleError("invalid", "O pacote não é um JSON válido.");
  }
  return readTurnoBundle(document);
}

/**
 * Remove the staged folder after a successful apply. The id is validated exactly as on read, and
 * the resolved folder must still be under the staging root; a failure is the caller's to log, not
 * a reason to fail the import that already committed.
 */
export async function deleteStagedBundle(
  id: string,
  stagingDir: string = importStagingDir(),
): Promise<boolean> {
  if (!STAGED_IMPORT_ID.test(id)) return false;
  let root: string;
  try {
    root = await realpath(stagingDir);
  } catch {
    return false;
  }
  const candidate = join(root, id);
  let resolved: string;
  try {
    resolved = await realpath(candidate);
  } catch {
    return false;
  }
  if (!resolved.startsWith(`${root}${sep}`)) return false;
  await rm(resolved, { recursive: true, force: true });
  return true;
}
