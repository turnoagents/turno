import { mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";

/**
 * The bytes of an uploaded or imported document, kept under a directory of their own.
 *
 * The database holds the relative path, never an absolute one from a request. `absolute()` is the
 * only way from the former to the latter, and it refuses a path that escapes the root, so a
 * document title can never become `../../etc/passwd`.
 */
export function createKnowledgeStorage(root: string) {
  const base = resolve(root);

  function absolute(relative: string): string {
    const path = resolve(base, relative);
    if (path !== base && !path.startsWith(`${base}${sep}`)) {
      throw new Error("knowledge_path_escapes_root");
    }
    return path;
  }

  return {
    root: base,
    absolute,

    async write(relative: string, bytes: Uint8Array): Promise<void> {
      const path = absolute(relative);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, bytes, { mode: 0o600 });
    },

    async read(relative: string): Promise<Uint8Array> {
      /*
       * A Uint8Array, NOT THE Buffer `readFile` HANDS BACK. A Buffer IS a Uint8Array by inheritance,
       * so the type was satisfied and every test that fed bytes from a literal passed — but `unpdf`
       * checks for a plain Uint8Array and refuses a Buffer with "Please provide binary data as
       * `Uint8Array`, rather than `Buffer`". That is why every PDF upload failed on the screen while
       * TXT, CSV, Markdown and Excel were fine: only the PDF path reaches that library. Copying the
       * bytes here fixes it for every caller, not just the one that complained.
       */
      return new Uint8Array(await readFile(absolute(relative)));
    },

    async remove(relative: string): Promise<void> {
      try {
        await unlink(absolute(relative));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    },

    async removeDirectory(relative: string): Promise<void> {
      await rm(absolute(relative), { recursive: true, force: true });
    },
  };
}

export type KnowledgeStorage = ReturnType<typeof createKnowledgeStorage>;
