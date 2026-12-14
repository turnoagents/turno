import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

/**
 * Where a secret lives for the length of one task, on the computer that runs the command.
 *
 * WHY HERE AND NOT ON THE SERVER. A Bot's shell runs in this container, which does not mount the
 * server's disk (nor the Hermes home). A file written by the server is a file this shell cannot open,
 * so the value has to be written by the process that owns a filesystem the command can read — this
 * one.
 *
 * THE FOLDER IS OUTSIDE THE WORKSPACE, on purpose. Everything under the workspace is reachable through
 * `/files/list` and `/files/read`, and a Bot that could enumerate its own secrets would not need to ask
 * for them. The root is a sibling of the workspace on the container's own disk, mode 0700, with one
 * directory per secret and the file named by the variable the command reads.
 *
 * The file is mode 0600, removed at the end of the run by the caller, and also by the sweep — for the
 * server that died before it could ask.
 */
export const SECRETS_ROOT =
  process.env.SECRETS_DIR?.trim() || "/var/lib/openbot-secrets";

/** A name the shell can use as a variable, matched by the server's own rule. */
const NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

/**
 * An arbitrary id becomes one path segment.
 *
 * The id comes from the server, but it names a directory and this process runs as root: a shape check
 * here is the difference between "the vault's id" and "../../etc". Only letters, digits, dash and
 * underscore, never empty.
 */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export class SecretPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretPathError";
  }
}

export type SecretFiles = ReturnType<typeof createSecretFiles>;

/** How often the computer removes files past their `.expires`. */
export const SECRET_SWEEP_MS = 60_000;

/**
 * Remove expired files on a timer.
 *
 * The turn's own cleanup is the ordinary path; this is for the exits it cannot cover — a server
 * that died, a process killed mid-turn, a file written by an older build — and it is what makes
 * `.expires` true instead of decorative. Only the count is logged: a path names a file while it
 * exists, and the sweep itself must not become the leak.
 */
export function startSecretSweep(
  files: SecretFiles,
  intervalMs: number = SECRET_SWEEP_MS,
) {
  const timer = setInterval(() => {
    void files
      .sweep()
      .then((removed) => {
        if (removed.length)
          console.info(
            JSON.stringify({ type: "secrets-swept", removed: removed.length }),
          );
      })
      .catch((error: unknown) => {
        console.warn(
          JSON.stringify({
            type: "secrets-sweep-failed",
            name: error instanceof Error ? error.name : "unknown",
          }),
        );
      });
  }, intervalMs);
  // A timer does not keep the computer alive when its work is done.
  timer.unref?.();
  return () => clearInterval(timer);
}

export function createSecretFiles(root: string = SECRETS_ROOT) {
  const pathsFor = (id: string, name: string) => {
    if (!ID.test(id)) throw new SecretPathError("The secret id is not usable.");
    if (!NAME.test(name))
      throw new SecretPathError("The secret name is not a variable name.");
    const directory = join(root, id);
    return { directory, file: join(directory, name) };
  };

  return {
    /**
     * Write the value where the command of this Bot can read it, and answer the path.
     *
     * The expiry is written beside the value so the sweep can age a file out without asking the
     * server what became of it.
     */
    async put(input: {
      id: string;
      name: string;
      value: string;
      expiresAt: number;
    }): Promise<{ path: string }> {
      const { directory, file } = pathsFor(input.id, input.name);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      // `mode` on mkdir is masked by the umask, so it is set again on the directory itself.
      await chmod(directory, 0o700);
      await writeFile(file, input.value, { mode: 0o600, encoding: "utf8" });
      await chmod(file, 0o600);
      await writeFile(join(directory, ".expires"), String(input.expiresAt), {
        mode: 0o600,
        encoding: "utf8",
      });
      return { path: file };
    },

    /** Forget one secret: the whole directory, so the value and its expiry go together. */
    async remove(id: string): Promise<boolean> {
      // Checked before it reaches the filesystem, for the reason the id is checked above.
      if (!ID.test(id))
        throw new SecretPathError("The secret id is not usable.");
      await rm(join(root, id), { recursive: true, force: true });
      return true;
    },

    /**
     * Remove everything past its expiry.
     *
     * The safety net for the case the design cannot avoid: a server that died between writing a secret
     * and the task ending. A directory with no `.expires` beside it counts as expired, because a
     * half-written entry is not one to keep.
     */
    async sweep(now = Date.now()): Promise<string[]> {
      let entries: string[];
      try {
        entries = await readdir(root);
      } catch {
        return [];
      }
      const removed: string[] = [];
      for (const entry of entries) {
        if (!ID.test(entry)) continue;
        const directory = join(root, entry);
        let expires = 0;
        try {
          expires = Number(await readFile(join(directory, ".expires"), "utf8"));
        } catch {
          expires = 0;
        }
        if (Number.isFinite(expires) && expires > now) continue;
        await rm(directory, { recursive: true, force: true });
        removed.push(entry);
      }
      return removed;
    },
  };
}
