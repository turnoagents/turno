import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";

/**
 * The bridge's client for delivering a file a Hermes run produced (`F1`).
 *
 * WHY THE BRIDGE SENDS THE BYTES RATHER THAN A PATH. The bridge can read the file — it shares the
 * Hermes home — but it holds no database and no storage, and the conversation's files live in the
 * server's `attachments` table. A path handed to the server would work only while both processes
 * share a filesystem and that file is never moved; bytes are what actually need to outlive the run.
 *
 * THE SAME PATH RULE RUNS HERE AS ON THE SERVER, and it used to not run here at all. The first
 * version of this file resolved any absolute path it was given and sent it, which meant a model that
 * echoed `MEDIA:/opt/data/profiles/bot-x/.env` — or `/proc/self/environ` after reading a page about
 * it — had its bytes copied into a conversation. Two rules now stand in the way:
 *
 *  1. THE ROOTS COME FROM THE SERVER, with the profile this bridge is configured for. A model writes
 *     the answer text; nothing it writes can add a folder to this list.
 *  2. THE PATH IS RESOLVED FIRST, so a symlink planted inside a working folder is compared by where
 *     it actually points, and a name that is a secret is refused even inside one.
 *
 * The server re-checks all of it with `readSharedFile`; this half exists so a doomed delivery is
 * refused before a 50MB body is read into memory.
 *
 * BEST-EFFORT ON THE VERY SAME TERMS AS THE RUN JOURNAL. A file that cannot be delivered must not
 * fail an answer the person is already reading: the run still streams, the text still arrives, and
 * the failure is logged. The difference from the journal is that this one is visible to the person —
 * they were told a file was coming and it is not there — so the caller keeps the reason.
 */

export type DeliveredFileResult =
  | { ok: true; id: string; name: string; size: number }
  | { ok: false; reason: string };

/**
 * Names never delivered, whatever folder they are in.
 *
 * Kept in step with `DENIED_BASENAMES` and `DENIED_SUFFIXES` in the server's `files/path-safety.ts`.
 * Duplicated rather than shared because the bridge is a separate package with its own build; the
 * server's copy is the one that decides, and this one only avoids a pointless upload.
 */
const DENIED_BASENAMES = new Set([
  ".env",
  ".netrc",
  ".npmrc",
  ".pgpass",
  ".git-credentials",
  "auth.json",
  "credentials.json",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "config.yaml",
  "profile.yaml",
  "secrets.json",
  "token.json",
]);

const DENIED_SUFFIXES = [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks"];

/** Folders never delivered from, whatever root contains them. */
const DENIED_PREFIXES = ["/proc", "/sys", "/etc"];

/** Whether this resolved path names something that must never leave the machine. */
export function isRefusedBridgePath(resolved: string): boolean {
  const parts = resolved.split(/[\\/]/).filter((part) => part.length > 0);
  const base = (parts.at(-1) ?? "").toLowerCase();
  if (DENIED_BASENAMES.has(base)) return true;
  if (base.startsWith(".env.")) return true;
  if (DENIED_SUFFIXES.some((suffix) => base.endsWith(suffix))) return true;
  const normalized = `/${parts.join("/")}`;
  return DENIED_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

/** Whether `candidate` is inside `root`, both already resolved, compared by path segment. */
export function isInsideRoot(root: string, candidate: string): boolean {
  if (root === candidate) return false;
  const rel = relative(root, candidate);
  if (rel === "") return false;
  if (isAbsolute(rel)) return false;
  return !rel.startsWith(`..${sep}`) && rel !== "..";
}

export type HermesFileDelivery = {
  /**
   * Hand one file over, on behalf of the run whose signed assertion is `run`.
   *
   * `roots` is required, not optional: a call that forgot it would have to mean "everything", and
   * the one thing this function must never do is read a path a model chose. The caller computes them
   * from the Bot's profile, and an empty list refuses every file.
   */
  deliver(input: {
    run: string;
    threadId: string;
    roots: readonly string[];
    path: string;
  }): Promise<DeliveredFileResult>;
};

const TIMEOUT_MS = 30_000;

export function createHermesFileDelivery(
  options: { url: string; token: string },
  fetchImpl: typeof fetch = fetch,
): HermesFileDelivery {
  const url = `${options.url.replace(/\/+$/, "")}`;

  return {
    async deliver(input) {
      const path = input.path.trim();
      if (!path) return { ok: false, reason: "no path" };
      if (!isAbsolute(path))
        return { ok: false, reason: "the path is not absolute" };

      /*
       * `realpath` before anything else, so the check and the read describe one file: a symlink is
       * judged by its target, and a link swapped between the two calls cannot make them disagree.
       */
      const resolved = await realpath(path).catch(() => null);
      if (!resolved) return { ok: false, reason: "the file is not there" };

      /*
       * THE ROOTS DECIDE, and an empty list delivers nothing rather than everything: a bridge that
       * was configured without them is a bridge that must not hand files over.
       */
      /*
       * EACH ROOT IS RESOLVED FIRST, and this is load-bearing rather than tidy. The file's path is
       * already resolved by `realpath`, so on a machine where a root is itself a symlink — `/tmp` on
       * macOS points at `/private/tmp` — comparing a resolved file against an unresolved root
       * refuses every legitimate file inside it. That was a real bug in the first version of this
       * check, found by a test that expected a working-file delivery to succeed.
       */
      const roots: string[] = [];
      for (const root of input.roots) {
        const trimmed = root.trim();
        if (trimmed.length === 0 || !isAbsolute(trimmed)) continue;
        roots.push(await realpath(trimmed).catch(() => trimmed));
      }
      if (roots.length === 0)
        return {
          ok: false,
          reason: "this bridge has no folder it may deliver from",
        };
      const allowed = roots.some((root) => isInsideRoot(root, resolved));
      if (!allowed)
        return {
          ok: false,
          reason: "the file is outside the folders this run may share",
        };
      if (isRefusedBridgePath(resolved))
        return { ok: false, reason: "that file is one this run may not share" };

      const details = await stat(resolved).catch(() => null);
      if (!details?.isFile())
        return { ok: false, reason: "that is not a file" };

      const bytes = await readFile(resolved).catch(() => null);
      if (!bytes) return { ok: false, reason: "the file could not be read" };

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        const response = await fetchImpl(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.token}`,
            "content-type": "application/octet-stream",
            "x-openbot-run": input.run,
            "x-openbot-thread": input.threadId,
            "x-openbot-path": encodeURIComponent(resolved),
          },
          body: new Uint8Array(bytes),
          signal: controller.signal,
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as {
            error?: string;
          } | null;
          return {
            ok: false,
            reason: body?.error ?? `the server answered ${response.status}`,
          };
        }
        const body = (await response.json().catch(() => null)) as {
          id?: string;
          name?: string;
          size?: number;
        } | null;
        if (!body?.id)
          return { ok: false, reason: "the server sent no file id" };
        return {
          ok: true,
          id: body.id,
          name: body.name ?? "file",
          size: body.size ?? bytes.byteLength,
        };
      } catch (error) {
        return {
          ok: false,
          reason:
            error instanceof Error && error.name === "AbortError"
              ? "the delivery timed out"
              : "the server could not be reached",
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
