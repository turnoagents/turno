import { spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

/** Runs hermes-pool-clear.py for one provider and returns its stdout. Injected so tests need no Python. */
export type PoolClearRun = (provider: string) => Promise<string>;

const PROVIDER = /^[a-z0-9-]{1,64}$/;

/**
 * Removes a provider from the Hermes pool while its gateway is confirmed stopped, then checks the
 * files on disk. A success is only reported when the script says nothing resolves AND no auth file
 * still holds the provider; the script's own word alone is not enough.
 */
export function createHermesPoolClearer(options: {
  home: string;
  provider: string;
  run: PoolClearRun;
}) {
  if (!PROVIDER.test(options.provider)) throw new Error("Invalid provider.");
  return {
    async clear(): Promise<{ cleared: string[] }> {
      const result = parseClearResult(await options.run(options.provider));
      if (result.remaining !== 0)
        throw new Error("The credential pool still resolves this provider.");
      await assertAbsentOnDisk(options.home, options.provider);
      return { cleared: result.cleared };
    },
    /** Read every auth store back without running the remover; boot recovery verifies after start. */
    async verify(): Promise<void> {
      await assertAbsentOnDisk(options.home, options.provider);
    },
  };
}

/** The production runner: the installation's Hermes Python, isolated with -I, and a hard timeout. */
export function hostPoolRunner(options: {
  python: string;
  source: string;
  script: string;
  home: string;
  timeoutMs?: number;
}): PoolClearRun {
  return (provider) =>
    new Promise<string>((resolveRun, reject) => {
      const child = spawn(
        options.python,
        ["-I", resolve(options.script), resolve(options.source), provider],
        {
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            HERMES_HOME: options.home,
            PYTHONDONTWRITEBYTECODE: "1",
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let out = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("Credential removal timed out."));
      }, options.timeoutMs ?? 60_000);
      child.stdout.on("data", (part: Buffer) => {
        out += part.toString();
        if (out.length > 4096) child.kill("SIGKILL");
      });
      // Standard error can carry paths or tokens from a failing import; it is never returned.
      child.stderr.resume();
      child.once("error", () => {
        clearTimeout(timer);
        reject(new Error("Credential removal could not start."));
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        if (code !== 0) reject(new Error("Credential removal failed."));
        else resolveRun(out);
      });
    });
}

function parseClearResult(stdout: string): {
  cleared: string[];
  remaining: number;
} {
  const line = stdout.trim().split("\n").at(-1) ?? "";
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new Error("Credential removal returned an unreadable result.");
  }
  const row = value as Record<string, unknown>;
  if (
    row?.status !== "ok" ||
    !Array.isArray(row.cleared) ||
    !row.cleared.every((item) => typeof item === "string") ||
    typeof row.remaining !== "number" ||
    !Number.isInteger(row.remaining)
  )
    throw new Error("Credential removal returned an unexpected result.");
  return { cleared: row.cleared as string[], remaining: row.remaining };
}

/** Every auth file under the home: the root store and each profile's own store. */
async function authFiles(home: string): Promise<string[]> {
  const files = [join(home, "auth.json")];
  let profiles: string[] = [];
  try {
    profiles = await readdir(join(home, "profiles"));
  } catch {
    profiles = [];
  }
  for (const name of profiles)
    files.push(join(home, "profiles", name, "auth.json"));
  return files;
}

async function assertAbsentOnDisk(
  home: string,
  provider: string,
): Promise<void> {
  for (const file of await authFiles(home)) {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw new Error("An auth file could not be read back.");
    }
    let store: Record<string, unknown>;
    try {
      store = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error("An auth file could not be parsed back.");
    }
    const providers = store.providers as Record<string, unknown> | undefined;
    const pool = store.credential_pool as Record<string, unknown> | undefined;
    if (providers && providers[provider] !== undefined)
      throw new Error("An auth file still holds the provider state.");
    const entries = pool?.[provider];
    if (Array.isArray(entries) && entries.length > 0)
      throw new Error("An auth file still holds pool entries.");
  }
}
