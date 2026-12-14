import {
  chmod,
  mkdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/**
 * The installation's own model, kept in a 0600 file rather than a database row.
 *
 * WHY A FILE. The key may not reach Postgres, a log or a response (Atlas, B3). The same file is
 * what a Hermes profile reads for `OPENBOT_MODEL_API_KEY`, and what an operator can inspect or
 * remove with the tools they already use on this machine. The provider and model live beside the
 * key because they are one decision: a key for one provider and a model from another is a run that
 * fails at the first message.
 *
 * THE FILE IS OPTIONAL. Absent means the deployment still runs on what its environment says
 * (`source: "env"`). An administrator's save writes it; withdrawing the credential removes the key
 * line and leaves the provider/model choice visible, so the screen can say the key is missing.
 */
/** The providers whose credential the installation itself holds. */
export type InstallationProvider =
  | "openai"
  | "anthropic"
  | "google"
  | "openai-chatgpt";

/**
 * The provider saved as the default. Installation providers use their own key; an account vendor
 * (`xai`, `minimax`, `qwen`…) is served by a connected company account and has no key here.
 */
export type DeploymentProvider = string;

export type DeploymentModelSettings = {
  provider: DeploymentProvider;
  model: string;
  /** True when the default is served by a company account, not by the installation's key. */
  accountBacked: boolean;
  updatedAt: Date;
};

/** What each installation provider's key is called in the file and in the environment. */
export const PROVIDER_KEY_VARIABLE: Record<
  Exclude<InstallationProvider, "openai-chatgpt">,
  string
> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  google: "GOOGLE_API_KEY",
};

const INSTALLATION_PROVIDERS: ReadonlySet<string> = new Set([
  "openai",
  "anthropic",
  "google",
  "openai-chatgpt",
]);
const PROVIDER = "OPENBOT_MODEL_PROVIDER";
const MODEL = "OPENBOT_MODEL_NAME";
const ACCOUNT = "OPENBOT_MODEL_ACCOUNT";
const PROVIDER_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** Whether a default names one of the installation's own providers, rather than an account vendor. */
export function isInstallationProvider(
  provider: string,
): provider is InstallationProvider {
  return INSTALLATION_PROVIDERS.has(provider);
}

function parseEnv(source: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of source.split("\n")) {
    const match = /^\s*([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match?.[1]) values.set(match[1], match[2] ?? "");
  }
  return values;
}

function serialize(values: Map<string, string>): string {
  return `${[...values].map(([key, value]) => `${key}=${value}`).join("\n")}\n`;
}

function asProvider(value: string | undefined): DeploymentProvider | undefined {
  const provider = value?.trim();
  return provider && PROVIDER_PATTERN.test(provider) ? provider : undefined;
}

export function createDeploymentModelSettings(options: { file: string }) {
  const { file } = options;
  let writing: Promise<unknown> = Promise.resolve();

  async function readValues(): Promise<Map<string, string> | null> {
    try {
      return parseEnv(await readFile(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /** Atomic and 0600: a half-written file is a deployment whose next run has no key. */
  async function writeValues(values: Map<string, string>): Promise<void> {
    const directory = dirname(file);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700).catch(() => undefined);
    const temporary = join(directory, `.${basename(file)}.${process.pid}.tmp`);
    try {
      await writeFile(temporary, serialize(values), { mode: 0o600 });
      await rename(temporary, file);
      await chmod(file, 0o600);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  /** Serialised in this process: two saves of the same file would otherwise lose one key. */
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = writing.catch(() => undefined).then(work);
    writing = run;
    return run;
  }

  return {
    file,

    async read(): Promise<DeploymentModelSettings | null> {
      const values = await readValues();
      if (!values) return null;
      const provider = asProvider(values.get(PROVIDER));
      const model = values.get(MODEL)?.trim();
      if (!provider || !model) return null;
      const info = await stat(file).catch(() => null);
      return {
        provider,
        model,
        accountBacked: values.get(ACCOUNT) === "1",
        updatedAt: info?.mtime ?? new Date(),
      };
    },

    /** The key this installation holds for an installation provider, from the file only. */
    async keyFor(provider: DeploymentProvider): Promise<string | null> {
      if (!isInstallationProvider(provider) || provider === "openai-chatgpt")
        return null;
      const variable =
        PROVIDER_KEY_VARIABLE[provider as keyof typeof PROVIDER_KEY_VARIABLE];
      const values = await readValues();
      return values?.get(variable)?.trim() || null;
    },

    async save(input: {
      provider: DeploymentProvider;
      model: string;
      apiKey?: string;
      accountBacked?: boolean;
    }): Promise<DeploymentModelSettings> {
      return exclusive(async () => {
        const values = (await readValues()) ?? new Map<string, string>();
        values.set(PROVIDER, input.provider);
        values.set(MODEL, input.model);
        if (input.accountBacked) values.set(ACCOUNT, "1");
        else values.delete(ACCOUNT);
        if (isInstallationProvider(input.provider) && !input.accountBacked) {
          if (input.apiKey && input.provider !== "openai-chatgpt")
            values.set(
              PROVIDER_KEY_VARIABLE[
                input.provider as keyof typeof PROVIDER_KEY_VARIABLE
              ],
              input.apiKey,
            );
          // A switch among installation providers must not leave the old key looking active. An
          // account default keeps every installation key, because it does not use one.
          for (const [key, variable] of Object.entries(PROVIDER_KEY_VARIABLE)) {
            if (key !== input.provider) values.delete(variable);
          }
        }
        await writeValues(values);
        const info = await stat(file);
        return {
          provider: input.provider,
          model: input.model,
          accountBacked: input.accountBacked === true,
          updatedAt: info.mtime,
        };
      });
    },

    /** Remove one provider's key. The provider/model choice stays, so the screen can say "missing". */
    async clearCredential(provider: DeploymentProvider): Promise<void> {
      if (!isInstallationProvider(provider) || provider === "openai-chatgpt")
        return;
      await exclusive(async () => {
        const values = await readValues();
        if (!values) return;
        values.delete(
          PROVIDER_KEY_VARIABLE[provider as keyof typeof PROVIDER_KEY_VARIABLE],
        );
        await writeValues(values);
      });
    },
  };
}
