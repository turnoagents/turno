import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { configureGuidance } from "@openbot/shared/bot-prompt";
import { parse, stringify } from "yaml";
import { initSkillRecord } from "../learning/hermes-skills";

/**
 * One Hermes home, one profile per Bot.
 *
 * The profile is the isolation boundary: its own `config.yaml`, `.env`, sessions and model key. A
 * multiplexed Hermes serves each at `/p/<profile>`, and one profile's session list cannot see the
 * other's. The default home gets `gateway.multiplex_profiles: true`; the named profiles must NOT
 * carry that flag, or each would try to start a gateway of its own.
 *
 * THE MODEL KEY IS WRITTEN, NEVER RETURNED. It arrives from the deployment's credential store and
 * lands only in `profiles/<name>/.env` at mode 0600. The config refers to it as
 * `${OPENBOT_MODEL_API_KEY}`; no key appears in `config.yaml`, in a log line or in the return value.
 *
 * A profile created here is managed: its `mcp_servers` is the Platform bridge and nothing else, its
 * native toolsets are disabled, and a Bot removed from the deployment moves its directory out of the
 * served `profiles/` tree. A directory this module did not create is never touched.
 */
export type HermesProfileBot = {
  id: string;
  name: string;
  roleDescription?: string;
  /** Configure tools actually offered to this Bot through the platform MCP. */
  configureTools?: readonly string[];
  endpoint?: string | null;
  /**
   * This Bot runs on the Claude Plan, through the official Claude Code binary, instead of the
   * deployment's or its owner's model route. Its account is `claudeCodeAccountId`.
   */
  claudeCode?: boolean;
  /** Which named Claude Code account it runs on; absent, the operator's own folders. */
  claudeCodeAccountId?: string | null;
  /**
   * This Bot runs on the Antigravity Plan, through the official Antigravity CLI, instead of the
   * deployment's or its owner's model route. Its account is `antigravityPlanAccountId`.
   */
  antigravityPlan?: boolean;
  /** Which named Antigravity account it runs on. */
  antigravityPlanAccountId?: string | null;
  /**
   * This Bot's own model endpoint and key, when it is served through an owner's or the company's
   * proxy. Absent, the deployment's model is used.
   */
  model?: { provider: string; baseUrl: string; apiKey: string };
  /**
   * The model this Bot's panel chose, when it is not the profile's default. Its provider is the one
   * of `model` (the route it is reached through), so the name is only ever sent to that route.
   */
  defaultModel?: string;
  reasoningEffort?: string | null;
  /**
   * The panel's fallback list in order, for an `auto` policy. Each entry is reached through its own
   * route and its key goes only to the profile's 0600 `.env`. Absent or empty: no fallback.
   */
  fallback?: HermesProfileFallback[];
};

export type HermesProfileFallback = {
  provider: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  /**
   * The effort for this account route. Null leaves the provider's model default in force.
   */
  effort?: string | null;
};

export type HermesProfileModel = {
  provider: string;
  defaultModel: string;
  baseUrl?: string;
  /** OAuth credentials stay in the Hermes pool and are never copied into profile env files. */
  authMode?: "api-key" | "oauth" | "claude-code" | "antigravity-plan";
};

/**
 * Give a dedicated Claude Code HOME the macOS Keychain it needs to save a login.
 *
 * WHY. On macOS the CLI keeps the OAuth item in the login Keychain, under
 * `Claude Code-credentials-<sha256(config dir)[:8]>`, and the Keychain lives under
 * `$HOME/Library/Keychains`. A provisioned HOME has no `Library`, so the first login fails with
 * "Couldn't save your login… keychain" and the system opens "Keychains Not Found". The link below
 * lets that HOME reach the owner's real Keychain while the config directory stays separate; the
 * service name is scoped by the config directory, so it does not reuse the owner's personal login.
 *
 * A real directory or file at `Library/Keychains` is not ours to delete: refuse it and say what to
 * remove, rather than replacing something a person put there.
 */
export async function ensureMacKeychainBridge(
  homeDir: string,
  keychainDir: string,
): Promise<void> {
  const library = join(homeDir, "Library");
  await mkdir(library, { recursive: true, mode: 0o700 });
  await chmod(library, 0o700);
  const link = join(library, "Keychains");
  const target = resolve(keychainDir);
  let current: string | undefined;
  try {
    current = await readlink(link);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      const existing = await lstat(link).catch(() => undefined);
      if (existing && !existing.isSymbolicLink())
        throw new Error(
          `${link} exists and is not a symlink; remove it so the dedicated HOME can reach the login Keychain.`,
        );
      throw error;
    }
  }
  if (current === target) return;
  if (current === undefined) {
    const existing = await lstat(link).catch(() => undefined);
    if (existing && !existing.isSymbolicLink())
      throw new Error(
        `${link} exists and is not a symlink; remove it so the dedicated HOME can reach the login Keychain.`,
      );
    await symlink(target, link, "dir");
    return;
  }
  await rm(link, { force: true });
  await symlink(target, link, "dir");
}

export type HermesProfileProvisioner = {
  sync(
    bots: readonly HermesProfileBot[],
  ): Promise<{ written: string[]; removed: string[] }>;
  ensure(bot: HermesProfileBot): Promise<string>;
  remove(botId: string): Promise<boolean>;
};

const MANIFEST = ".openbot-profiles.json";
const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function profileNameFor(botId: string): string {
  const slug = botId
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const name = `bot-${slug || "bot"}`;
  if (PROFILE_NAME.test(name)) return name;
  return `bot-${createHash("sha1").update(botId).digest("hex").slice(0, 12)}`;
}

/**
 * The folders one Bot's Hermes runs may hand a file over from (`F1`).
 *
 * THREE ROOTS, EACH FOR A REASON THE PRODUCER DECIDES:
 *
 *  1. `<home>/profiles/<name>/work` — the profile's own working folder, where a run writes what it
 *     makes. Named `work` rather than the profile directory itself because the directory also holds
 *     `.env`, `config.yaml` and `profile.yaml`; the denied-name rule would still refuse those, and the
 *     narrower root is the better shape of the same decision.
 *  2. `<home>/profiles/<name>/cache/images` — where Hermes caches an image a tool produced
 *     (`cache_image_from_bytes`), which is the path a `MEDIA:` marker names for a picture.
 *  3. `<home>/profiles/<name>/cache/audio` — the same, for text-to-speech output.
 *
 * WHY THE SERVER OWNS THIS AND NOT THE MODEL. The roots travel to the bridge with the profile it is
 * configured for, and both the bridge and this server check a delivered path against them. That is
 * what stops `MEDIA:/proc/self/environ` induced by a page the agent read: the path is inside none of
 * these, and no field the model writes can add one.
 */
export function sharedFileRoots(input: {
  /** The Hermes home this deployment owns. */
  home: string;
  botId: string;
}): string[] {
  const profile = join(input.home, "profiles", profileNameFor(input.botId));
  return [
    join(profile, "work"),
    join(profile, "cache", "images"),
    join(profile, "cache", "audio"),
  ];
}

function envNameFor(provider: string): string {
  switch (provider.toLowerCase()) {
    case "anthropic":
      return "ANTHROPIC_API_KEY";
    case "openrouter":
      return "OPENROUTER_API_KEY";
    case "xai":
      return "XAI_API_KEY";
    case "google":
    case "gemini":
      return "GOOGLE_API_KEY";
    default:
      return "OPENAI_API_KEY";
  }
}

async function readYaml(path: string): Promise<Record<string, unknown>> {
  try {
    const parsed = parse(await readFile(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

async function writeAtomic(
  path: string,
  contents: string,
  mode = 0o644,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, contents, { mode });
  await chmod(temporary, mode);
  await rename(temporary, path);
}

async function writeYaml(
  path: string,
  value: Record<string, unknown>,
): Promise<void> {
  await writeAtomic(path, stringify(value, { lineWidth: 100 }));
}

function objectAt(
  parent: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const value = parent[key];
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function envLines(contents: string): string[] {
  return contents.split("\n").filter((line) => line.trim() !== "");
}

function setEnv(contents: string, values: Record<string, string>): string {
  const wanted = new Map(Object.entries(values));
  const kept: string[] = [];
  for (const line of envLines(contents)) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
    if (match && wanted.has(match[1] as string)) {
      const key = match[1] as string;
      kept.push(`${key}=${wanted.get(key) as string}`);
      wanted.delete(key);
    } else {
      kept.push(line);
    }
  }
  for (const [key, value] of wanted) kept.push(`${key}=${value}`);
  return `${kept.join("\n")}\n`;
}

async function readManifest(home: string): Promise<string[]> {
  try {
    const parsed = JSON.parse(
      await readFile(join(home, "profiles", MANIFEST), "utf8"),
    ) as { profiles?: unknown };
    return Array.isArray(parsed.profiles)
      ? parsed.profiles.filter(
          (name): name is string =>
            typeof name === "string" && PROFILE_NAME.test(name),
        )
      : [];
  } catch {
    return [];
  }
}

async function writeManifest(home: string, profiles: string[]): Promise<void> {
  await writeAtomic(
    join(home, "profiles", MANIFEST),
    `${JSON.stringify({ profiles: [...new Set(profiles)].sort() }, null, 2)}\n`,
  );
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Ask the running gateway to serve a profile that was just written.
 *
 * THE GATEWAY RESCANS `profiles/` ON ITS OWN SCHEDULE, up to 30 seconds apart, and a `/p/<profile>`
 * request that arrives before its turn is answered "Unknown or unconfigured profile" — so the first
 * message a person sends after creating a Bot failed, and worked a moment later. Measured on the L1c
 * proof: the same Bot errored immediately and answered 32 seconds later, with nothing changed.
 *
 * THE CONTROL SOCKET IS THE GATEWAY'S OWN DOOR. It answers one JSON line per connection, and
 * `rescan-profiles` is the verb its CLI tells operators to send. It is a local socket in the shared
 * Hermes home, so it is only reachable by the processes this deployment runs.
 *
 * Best effort, deliberately: a gateway that is not up yet has probably not started its watcher
 * either, and its own first scan will find the profile; a profile written while the gateway is down
 * must not fail a Bot creation. The caller logs nothing on failure: the next run's lease ensures the
 * profile again and the watcher catches up.
 */
async function askGatewayToServe(home: string): Promise<void> {
  const socketPath = join(home, "gateway.sock");
  const { createConnection } = await import("node:net");
  await new Promise<void>((settle) => {
    const socket = createConnection(socketPath);
    const done = () => {
      socket.destroy();
      settle();
    };
    // A gateway that is not running, or a filesystem that cannot host the socket (a Docker
    // Desktop bind mount, which the gateway itself documents): nothing to ask.
    socket.setTimeout(2_000, done);
    socket.on("error", done);
    socket.on("connect", () => {
      socket.write(
        `${JSON.stringify({ verb: "rescan-profiles", protocol: 1 })}\n`,
      );
    });
    // One line back, or the connection closes: either way the ask is over.
    socket.on("data", done);
    socket.on("close", done);
  });
}

function mcpUrlFor(endpoint: string, bridgeHost?: string): string {
  const url = new URL(endpoint);
  if (bridgeHost) url.hostname = bridgeHost;
  url.pathname = "/mcp";
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function createHermesProfileProvisioner(options: {
  home: string;
  model: HermesProfileModel;
  mcpToken: string;
  disabledToolsets: readonly string[];
  /** The host Hermes uses to reach the bridge, when it is not the endpoint's host. */
  bridgeHost?: string;
  resolveApiKey: () => Promise<string>;
  /** Server-side check of the Hermes-owned pool, scoped to the installation. */
  hasOAuthCredential?: (provider: string) => Promise<boolean>;
  /**
   * The internal Claude Code engine. The binary and adapter are installed by the operator; this
   * module only points the profile at them and keeps the login and clean home private.
   *
   * `authDir` and `homeDir` are resolved per Bot by `authDirFor` and `homeDirFor`: every account of
   * the Claude Plan has its own folders, because two subscriptions never share one login.
   */
  claudeCode?: {
    acpCommand: string;
    claudeExecutable: string;
    /** SHA-256 of the official Claude Code binary; a mismatch refuses to provision. */
    sha256: string;
    pluginSource: string;
    /** The default folders, for a profile that names no account (tests and the operator's own). */
    authDir: string;
    homeDir: string;
    /** The account a Bot's Claude Code runs on, from the account it picked. */
    authDirFor?: (accountId: string) => string;
    homeDirFor?: (accountId: string) => string;
    /** True when the owner has signed in; checks the directory, never the credential contents. */
    hasLogin?: () => Promise<boolean>;
    /** For tests: the platform to prepare for. Defaults to the running platform. */
    platform?: NodeJS.Platform;
    /** macOS only: the owner's real Keychains directory. Defaults to `~/Library/Keychains`. */
    keychainDir?: string;
  };
  /**
   * The Antigravity Plan engine. The official CLI is downloaded on demand by the accounts module;
   * this provisioner only points a Bot at the account's own folders and copies the plugin.
   */
  antigravityPlan?: {
    executable: string;
    /** SHA-256 of the pinned official binary; a mismatch refuses to provision. */
    sha256: string;
    pluginSource: string;
    homeDirFor: (accountId: string) => string;
    appDataDirFor: (accountId: string) => string;
    geminiDirFor: (accountId: string) => string;
    /** True when the owner has signed this account in; checks the marker, never a token. */
    hasLogin?: (accountId: string) => Promise<boolean>;
  };
}): HermesProfileProvisioner {
  const profilesRoot = join(options.home, "profiles");
  const claudeCodePlugin = join(
    options.home,
    "plugins",
    "model-providers",
    "claude-code-acp",
  );
  let claudeCodeReady = false;

  /** One Claude Code account's folders, from the account it names; the defaults for none. */
  function claudeFolders(
    claude: NonNullable<typeof options.claudeCode>,
    accountId: string,
  ): { authDir: string; homeDir: string } {
    if (!accountId) return { authDir: claude.authDir, homeDir: claude.homeDir };
    return {
      authDir: claude.authDirFor?.(accountId) ?? claude.authDir,
      homeDir: claude.homeDirFor?.(accountId) ?? claude.homeDir,
    };
  }

  const antigravityPlugin = join(
    options.home,
    "plugins",
    "model-providers",
    "antigravity-acp",
  );
  let antigravityReady = false;

  /** One Antigravity account's folders, from the account the Bot names. */
  function antigravityFolders(
    plan: NonNullable<typeof options.antigravityPlan>,
    accountId: string,
  ): { home: string; app: string; gemini: string } {
    return {
      home: plan.homeDirFor(accountId),
      app: plan.appDataDirFor(accountId),
      gemini: plan.geminiDirFor(accountId),
    };
  }

  /** The plugin, once, after the pinned binary's checksum matches. */
  async function ensureAntigravityPlugin(): Promise<void> {
    if (!options.antigravityPlan)
      throw new Error(
        "Antigravity needs the pinned binary, the plugin and the account folders.",
      );
    const plan = options.antigravityPlan;
    if (!plan.executable)
      throw new Error("Antigravity needs the pinned official CLI.");
    if (!plan.sha256)
      throw new Error("Antigravity needs the pinned binary SHA-256.");
    if (antigravityReady) return;
    const actual = createHash("sha256")
      .update(await readFile(plan.executable))
      .digest("hex");
    if (actual !== plan.sha256.toLowerCase())
      throw new Error("The Antigravity binary hash does not match the lock.");
    await rm(antigravityPlugin, { recursive: true, force: true });
    await cp(plan.pluginSource, antigravityPlugin, {
      recursive: true,
      force: true,
    });
    antigravityReady = true;
  }

  /** One Bot's Antigravity account: private folders exist and the account is signed in. */
  async function ensureAntigravitySupport(
    accountId: string,
  ): Promise<{ home: string; app: string; gemini: string }> {
    await ensureAntigravityPlugin();
    if (!options.antigravityPlan)
      throw new Error("Antigravity needs the pinned binary and the plugin.");
    const folders = antigravityFolders(options.antigravityPlan, accountId);
    for (const directory of [folders.home, folders.app, folders.gemini]) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await chmod(directory, 0o700);
    }
    if (
      options.antigravityPlan.hasLogin &&
      !(await options.antigravityPlan.hasLogin(accountId))
    )
      throw new Error(
        "The Antigravity account is not signed in; connect it before provisioning.",
      );
    return folders;
  }

  async function removeAntigravitySupport(): Promise<void> {
    await rm(antigravityPlugin, { recursive: true, force: true });
    for (const name of await readdir(profilesRoot).catch(() => [])) {
      if (name.startsWith(".")) continue;
      const directory = join(profilesRoot, name);
      if (!(await stat(directory).catch(() => undefined))?.isDirectory())
        continue;
      await rm(
        join(directory, "plugins", "model-providers", "antigravity-acp"),
        {
          recursive: true,
          force: true,
        },
      );
    }
    antigravityReady = false;
  }

  /** The adapter plugin, once, after the official binary's checksum matches. */
  async function ensureClaudeCodePlugin(): Promise<void> {
    if (!options.claudeCode)
      throw new Error(
        "Claude Code needs the adapter, the official binary and the login directory.",
      );
    if (!options.claudeCode.claudeExecutable)
      throw new Error(
        "Claude Code needs CLAUDE_CODE_EXECUTABLE (the official binary).",
      );
    if (!options.claudeCode.sha256)
      throw new Error(
        "Claude Code needs HERMES_CLAUDE_CODE_SHA256 for the official binary.",
      );
    if (
      await exists(join(options.home, "home", ".claude", ".credentials.json"))
    )
      throw new Error(
        "The gateway HOME contains Claude Code credentials; the native Hermes path must stay off. Remove that file from the gateway home.",
      );
    if (claudeCodeReady) return;
    const actual = createHash("sha256")
      .update(await readFile(options.claudeCode.claudeExecutable))
      .digest("hex");
    if (actual !== options.claudeCode.sha256.toLowerCase())
      throw new Error(
        "The Claude Code binary hash does not match HERMES_CLAUDE_CODE_SHA256.",
      );
    await rm(claudeCodePlugin, { recursive: true, force: true });
    await cp(options.claudeCode.pluginSource, claudeCodePlugin, {
      recursive: true,
      force: true,
    });
    claudeCodeReady = true;
  }

  /** One Bot's Claude Code account is ready: its folders exist and the CLI says it is signed in. */
  async function ensureClaudeCodeSupport(folders: {
    authDir: string;
    homeDir: string;
  }): Promise<void> {
    await ensureClaudeCodePlugin();
    if (!options.claudeCode) return;
    // The owner needs the login directory to exist before the first sign-in; create it even when
    // the status check below says nobody is signed in yet.
    await mkdir(folders.authDir, {
      recursive: true,
      mode: 0o700,
    });
    await chmod(folders.authDir, 0o700);
    await mkdir(folders.homeDir, {
      recursive: true,
      mode: 0o700,
    });
    await chmod(folders.homeDir, 0o700);
    if ((options.claudeCode.platform ?? process.platform) === "darwin")
      await ensureMacKeychainBridge(
        folders.homeDir,
        options.claudeCode.keychainDir ??
          join(homedir(), "Library", "Keychains"),
      );
    if (options.claudeCode.hasLogin && !(await options.claudeCode.hasLogin()))
      throw new Error(
        `The Claude Code account is not signed in; run \`claude auth login\` in ${folders.authDir}.`,
      );
  }

  async function removeClaudeCodeSupport(): Promise<void> {
    if (options.model.authMode === "claude-code") return;
    await rm(claudeCodePlugin, { recursive: true, force: true });
    for (const name of await readdir(profilesRoot).catch(() => [])) {
      if (name.startsWith(".")) continue;
      const directory = join(profilesRoot, name);
      if (!(await stat(directory).catch(() => undefined))?.isDirectory())
        continue;
      await rm(
        join(directory, "plugins", "model-providers", "claude-code-acp"),
        { recursive: true, force: true },
      );
    }
    claudeCodeReady = false;
  }

  async function ensureDefaultConfig(): Promise<void> {
    const path = join(options.home, "config.yaml");
    const config = await readYaml(path);
    const gateway = objectAt(config, "gateway");
    gateway.multiplex_profiles = true;
    config.gateway = gateway;
    const platforms = objectAt(config, "platforms");
    const api = objectAt(platforms, "api_server");
    api.enabled = true;
    // The panel/API is closed from outside by publishing its port on 127.0.0.1, not by binding
    // loopback inside a container: a container's bridge must still reach it.
    platforms.api_server = api;
    config.platforms = platforms;
    await writeYaml(path, config);
  }

  async function ensure(bot: HermesProfileBot): Promise<string> {
    if (!bot.endpoint)
      throw new Error(
        `Bot ${bot.id} has no AG-UI endpoint, so it has no Hermes profile.`,
      );
    const name = profileNameFor(bot.id);
    const directory = join(profilesRoot, name);
    const configPath = join(directory, "config.yaml");
    const envPath = join(directory, ".env");
    const metaPath = join(directory, "profile.yaml");
    // Before anything runs: a skill the Hermes makes later is held for approval, but one already there
    // is taken as approved, so the record must exist first. See learning/hermes-skills.ts.
    await initSkillRecord(directory);
    // A Bot may be served through its owner's proxy: its own endpoint and key replace the deployment's
    // for this profile only. Every other Bot keeps the deployment's model exactly as before.
    const wantsClaudeCode = bot.claudeCode === true;
    const wantsAntigravity = bot.antigravityPlan === true;
    if (
      bot.model &&
      options.model.authMode &&
      options.model.authMode !== "api-key"
    )
      throw new Error("A Bot model override needs an API-key deployment.");
    if (wantsClaudeCode && !options.claudeCode)
      throw new Error(
        "Claude Code needs the adapter, the official binary and the login directory.",
      );
    if (wantsAntigravity && !options.antigravityPlan)
      throw new Error(
        "Antigravity needs the pinned binary, the plugin and the account folders.",
      );
    // The account this Bot's Claude Code runs on: its own folders, so two subscriptions never
    // share a login.
    // `wantsClaudeCode` implies `options.claudeCode` (the guard above throws), but the compiler
    // cannot see that through a ternary, so narrow it once with a name.
    const claudeSupport = wantsClaudeCode ? options.claudeCode : undefined;
    if (wantsClaudeCode && !claudeSupport)
      throw new Error("Claude Code needs the adapter and the login directory.");
    const folders = claudeSupport
      ? claudeFolders(claudeSupport, bot.claudeCodeAccountId ?? "")
      : undefined;
    const antigravitySupport = wantsAntigravity
      ? options.antigravityPlan
      : undefined;
    const antigravityAccountId = bot.antigravityPlanAccountId ?? "";
    const antigravityFoldersForBot = antigravitySupport
      ? antigravityFolders(antigravitySupport, antigravityAccountId)
      : undefined;
    const target = wantsClaudeCode
      ? {
          provider: "claude-code-acp",
          defaultModel:
            bot.defaultModel || options.model.defaultModel || "claude-opus-5-5",
          authMode: "claude-code" as const,
        }
      : wantsAntigravity
        ? {
            provider: "antigravity-acp",
            defaultModel:
              bot.defaultModel ||
              options.model.defaultModel ||
              "gemini-4-neon-high",
            authMode: "antigravity-plan" as const,
          }
        : bot.model
          ? {
              ...options.model,
              provider: bot.model.provider,
              baseUrl: bot.model.baseUrl,
              authMode: "api-key" as const,
            }
          : options.model;
    const keyFor = async () =>
      bot.model ? bot.model.apiKey : options.resolveApiKey();

    const oauth = target.authMode === "oauth";
    const claudeCode = target.authMode === "claude-code";
    const antigravityPlan = target.authMode === "antigravity-plan";
    const claude = claudeCode ? options.claudeCode : undefined;
    if (claudeCode && !claude)
      throw new Error(
        "Claude Code mode needs the adapter, the official binary and the login directory.",
      );
    if (oauth && target.provider !== "openai-codex")
      throw new Error(
        "OAuth is not supported for this Hermes profile provider.",
      );
    if (oauth && target.baseUrl)
      throw new Error("OAuth profiles cannot use a custom model endpoint.");
    if (claudeCode && target.provider !== "claude-code-acp")
      throw new Error(
        "Claude Code mode must use the claude-code-acp provider.",
      );
    if (claudeCode && target.baseUrl)
      throw new Error(
        "Claude Code profiles cannot use a custom model endpoint.",
      );
    if (claudeCode) {
      if (!folders)
        throw new Error(
          "Claude Code folders were not resolved for this profile.",
        );
      await ensureClaudeCodeSupport(folders);
    }
    if (antigravityPlan) {
      if (!antigravityFoldersForBot)
        throw new Error(
          "Antigravity folders were not resolved for this profile.",
        );
      await ensureAntigravitySupport(antigravityAccountId);
    }
    const apiKey = oauth || claudeCode || antigravityPlan ? "" : await keyFor();
    if (oauth && !(await options.hasOAuthCredential?.(target.provider)))
      throw new Error(
        "The model account is not connected; connect it before provisioning.",
      );
    if (!oauth && !claudeCode && !antigravityPlan && !apiKey)
      throw new Error(
        `The deployment's model key is missing; profile ${name} was not provisioned.`,
      );

    const config = await readYaml(configPath);
    if (oauth || claudeCode || antigravityPlan) {
      const auth = objectAt(config, "auth");
      auth.adopt_external_logins = false;
      config.auth = auth;
    }
    const model = objectAt(config, "model");
    model.default = bot.defaultModel ?? target.defaultModel;
    model.provider = claudeCode
      ? "claude-code-acp"
      : antigravityPlan
        ? "antigravity-acp"
        : target.provider;
    if (target.baseUrl) model.base_url = target.baseUrl;
    else delete model.base_url;
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Hermes expands ${VAR} from the profile's .env
    if (target.baseUrl) model.api_key = "${OPENBOT_MODEL_API_KEY}";
    else delete model.api_key;
    config.model = model;
    /*
     * The fallback chain goes in only when the caller passes one, which the panel does for an `auto`
     * policy: Hermes then switches on its own. An `ask` policy passes none, so Hermes never switches
     * without the person's answer. Each key is referenced by name and lives in the .env, never here.
     */
    const fallbacks = bot.fallback ?? [];
    if (fallbacks.length > 0 && (oauth || claudeCode || antigravityPlan))
      throw new Error("A fallback model needs an API-key profile.");
    if (fallbacks.length > 0)
      config.fallback_model = fallbacks.map((entry, index) => ({
        provider: entry.provider,
        model: entry.model,
        base_url: entry.baseUrl,
        // The placeholder is a template literal with an escaped dollar, so it is a plain string to Hermes.
        api_key: `\${OPENBOT_FALLBACK_KEY_${index + 1}}`,
      }));
    else delete config.fallback_model;

    const meta = await readYaml(metaPath);
    const agent = objectAt(config, "agent");
    agent.disabled_toolsets = [...options.disabledToolsets];
    const overrides = objectAt(agent, "reasoning_overrides");
    if (typeof meta.openbot_primary_effort_model === "string")
      delete overrides[meta.openbot_primary_effort_model];
    if (bot.defaultModel && bot.reasoningEffort) {
      overrides[bot.defaultModel] = bot.reasoningEffort;
      meta.openbot_primary_effort_model = bot.defaultModel;
    } else delete meta.openbot_primary_effort_model;
    if (Object.keys(overrides).length) agent.reasoning_overrides = overrides;
    else delete agent.reasoning_overrides;
    // Each account route carries its own effort, even when another route serves the same model.
    // A null entry explicitly leaves the choice to the model, never to a global Hermes setting.
    const routes: Record<string, Record<string, string | null>> = {};
    for (const entry of fallbacks) {
      const url = entry.baseUrl.replace(/\/+$/, "");
      const route = routes[url] ?? {};
      route[entry.model] = entry.effort ?? null;
      routes[url] = route;
    }
    if (Object.keys(routes).length) agent.openbot_fallback_reasoning = routes;
    else delete agent.openbot_fallback_reasoning;
    config.agent = agent;
    if (claudeCode) {
      // The Claude Code session has no native tools; its only tools are the Platform MCP. Keep
      // them eager instead of behind Hermes' tool_search bridge, which the ACP model does not
      // discover on its own.
      const tools = objectAt(config, "tools");
      const search = objectAt(tools, "tool_search");
      search.enabled = "off";
      tools.tool_search = search;
      config.tools = tools;
      /*
       * Hermes asks the model for a session name, on the same Claude plan that answers the person,
       * and Turno shows its own name for a conversation (#479). Only the model call is turned off:
       * Hermes keeps the name it derives from the first message, which `session_search` matches.
       */
      const auxiliary = objectAt(config, "auxiliary");
      const naming = objectAt(auxiliary, "title_generation");
      naming.model_upgrade_enabled = false;
      auxiliary.title_generation = naming;
      config.auxiliary = auxiliary;
    }

    // Production profiles reach the Platform bridge and nothing else. A profile is managed by this
    // deployment; a Hermes server the operator added for another purpose does not belong here.
    config.mcp_servers = {
      plataforma: {
        /*
         * The bridge is a child of the SERVER, on the server's loopback, and the gateway is another
         * container: `http://127.0.0.1:47821/mcp` names the gateway's own loopback, where
         * nothing listens, so every profile logged "All connection attempts failed" and the Bot ran
         * with no tools at all. `bridgeHost` is how a deployment says which name the gateway reaches
         * the server by; the desktop sets it to `server`, the compose service's own name.
         */
        url: mcpUrlFor(bot.endpoint, options.bridgeHost),
        // biome-ignore lint/suspicious/noTemplateCurlyInString: Hermes expands ${VAR} from the profile's .env
        headers: { Authorization: "Bearer ${OPENBOT_MCP_TOKEN}" },
        // The Platform MCP owns the approval. Hermes' native gate would ask before the MCP call and
        // produce a second card for the same action. `full` is Hermes' accepted trust value; the
        // `trusted` spelling is read as untrusted and logs a warning.
        trust: "full",
      },
    };

    const platforms = objectAt(config, "platforms");
    const api = objectAt(platforms, "api_server");
    api.enabled = true;
    platforms.api_server = api;
    config.platforms = platforms;

    await writeYaml(configPath, config);
    /*
     * A multiplexed gateway loads model-provider plugins from the PROFILE's own home, not from
     * the root home. Without this copy the provider is `Unknown provider 'claude-code-acp'` on
     * the first turn even though the login is fine.
     */
    if (claudeCode && options.claudeCode) {
      const profilePlugin = join(
        directory,
        "plugins",
        "model-providers",
        "claude-code-acp",
      );
      await rm(profilePlugin, { recursive: true, force: true });
      await cp(options.claudeCode.pluginSource, profilePlugin, {
        recursive: true,
        force: true,
      });
    }
    if (antigravityPlan && options.antigravityPlan) {
      const profilePlugin = join(
        directory,
        "plugins",
        "model-providers",
        "antigravity-acp",
      );
      await rm(profilePlugin, { recursive: true, force: true });
      await cp(options.antigravityPlan.pluginSource, profilePlugin, {
        recursive: true,
        force: true,
      });
    }

    const existingEnv = await readFile(envPath, "utf8").catch(() => "");
    const providerKey = envNameFor(target.provider);
    /*
     * A custom endpoint lives in two places, and Hermes needs both.
     *
     * `model.base_url` says where this profile's model is. For a BUILT-IN provider (openai,
     * anthropic…) Hermes resolves the route from auth, and the environment's own base URL wins:
     * with only `model.base_url` set, a profile pointed at somebody's compatible server still sent
     * its calls to api.openai.com, with that server's key — measured on the L1c proof, where the
     * gateway answered 401 from OpenAI with the fake endpoint's key. The variable is the one
     * Hermes' own auth module reads for that provider (`auth.py`, the `OPENAI_BASE_URL` entry), so
     * it is written beside the key, per provider, and only when a base URL was given. Anthropic is
     * the one with a different name for it.
     */
    const providerBaseUrl = target.baseUrl?.trim();
    const baseUrlVariable =
      providerBaseUrl === undefined
        ? undefined
        : target.provider === "anthropic"
          ? "ANTHROPIC_BASE_URL"
          : "OPENAI_BASE_URL";
    // The multiplexed API server authenticates /p/<profile>/ with that PROFILE's own key; a
    // profile without one fails closed. Generated once and kept in the 0600 .env, which is also
    // the file the per-Bot bridge points HERMES_API_KEY_FILE at.
    const serverKey =
      /^API_SERVER_KEY=(.+)$/m.exec(existingEnv)?.[1]?.trim() ||
      randomBytes(32).toString("base64url");
    const credentialFree = oauth || claudeCode || antigravityPlan;
    const cleanEnv = credentialFree
      ? envLines(existingEnv)
          .filter(
            (line) =>
              !/^(OPENBOT_MODEL_API_KEY|OPENAI_API_KEY|OPENAI_BASE_URL|ANTHROPIC_API_KEY|ANTHROPIC_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_BASE_URL|OPENROUTER_API_KEY|XAI_API_KEY|GOOGLE_API_KEY)=/.test(
                line,
              ),
          )
          .join("\n")
      : existingEnv;
    // Keys of an earlier chain are dropped, so the .env holds exactly this chain's keys and no others.
    const baseEnv = envLines(cleanEnv)
      .filter((line) => !/^OPENBOT_FALLBACK_KEY_\d+=/.test(line))
      .join("\n");
    const env = setEnv(baseEnv, {
      ...Object.fromEntries(
        fallbacks.map((entry, index) => [
          `OPENBOT_FALLBACK_KEY_${index + 1}`,
          entry.apiKey,
        ]),
      ),
      OPENBOT_MCP_TOKEN: options.mcpToken,
      ...(claude
        ? {
            OPENBOT_MCP_URL: mcpUrlFor(bot.endpoint, options.bridgeHost),
            HERMES_CLAUDE_CODE_ACP_COMMAND: claude.acpCommand,
            // This Bot's own account folders, never another account's login.
            CLAUDE_CONFIG_DIR: folders?.authDir,
            CLAUDE_CODE_EXECUTABLE: claude.claudeExecutable,
            HERMES_CLAUDE_CODE_HOME: folders?.homeDir,
          }
        : {}),
      ...(antigravityPlan && options.antigravityPlan && antigravityFoldersForBot
        ? {
            OPENBOT_MCP_URL: mcpUrlFor(bot.endpoint, options.bridgeHost),
            HERMES_ANTIGRAVITY_COMMAND: options.antigravityPlan.executable,
            HERMES_ANTIGRAVITY_ARGS: "acp",
            HERMES_ANTIGRAVITY_HOME: antigravityFoldersForBot.home,
            HERMES_ANTIGRAVITY_APP_DATA_DIR: antigravityFoldersForBot.app,
            HERMES_ANTIGRAVITY_GEMINI_DIR: antigravityFoldersForBot.gemini,
          }
        : {}),
      API_SERVER_KEY: serverKey,
      ...(credentialFree
        ? {}
        : { OPENBOT_MODEL_API_KEY: apiKey, [providerKey]: apiKey }),
      ...(baseUrlVariable && providerBaseUrl
        ? { [baseUrlVariable]: providerBaseUrl }
        : {}),
    });
    await writeAtomic(envPath, env, 0o600);

    const role =
      bot.roleDescription?.trim() ||
      `${bot.name} — a Turno Bot served by this Hermes installation.`;
    meta.description = [
      role,
      ...configureGuidance(bot.configureTools ?? []),
    ].join("\n");
    meta.description_auto = true;
    await writeYaml(metaPath, meta);

    const manifest = await readManifest(options.home);
    await writeManifest(options.home, [...manifest, name]);
    /*
     * Awaited, not merely fired: the person's next message arrives a moment after this returns, and
     * a rescan still in flight would leave the run answered "Unknown or unconfigured profile". The
     * ask is bounded (two seconds) and never fails the creation — see askGatewayToServe.
     */
    await askGatewayToServe(options.home).catch(() => undefined);
    return name;
  }

  async function remove(botId: string): Promise<boolean> {
    const name = profileNameFor(botId);
    const directory = join(profilesRoot, name);
    if (!(await exists(directory))) return false;
    const trash = join(
      profilesRoot,
      ".openbot-removed",
      `${name}-${Date.now()}`,
    );
    await mkdir(dirname(trash), { recursive: true });
    await rename(directory, trash);
    await writeManifest(
      options.home,
      (await readManifest(options.home)).filter((entry) => entry !== name),
    );
    return true;
  }

  return {
    async sync(bots) {
      // The adapter plugin is installed once, when any Bot's profile needs it; each Bot's own
      // account folders are made as that profile is written (`ensure`), never here.
      if (bots.some((bot) => bot.claudeCode)) {
        await ensureClaudeCodePlugin();
      } else if (
        options.model.authMode !== "claude-code" ||
        !bots.some((bot) => bot.claudeCode)
      ) {
        await removeClaudeCodeSupport();
      }
      if (bots.some((bot) => bot.antigravityPlan)) {
        await ensureAntigravityPlugin();
      } else if (options.model.authMode !== "antigravity-plan") {
        await removeAntigravitySupport();
      }
      await ensureDefaultConfig();
      const wanted = new Map<string, HermesProfileBot>();
      for (const bot of bots) wanted.set(profileNameFor(bot.id), bot);
      const written: string[] = [];
      for (const [name, bot] of wanted) {
        const actual = await ensure(bot);
        if (actual === name) written.push(name);
      }
      const manifest = await readManifest(options.home);
      const removed: string[] = [];
      for (const name of manifest) {
        if (wanted.has(name)) continue;
        const directory = join(profilesRoot, name);
        if (await exists(directory)) {
          const trash = join(
            profilesRoot,
            ".openbot-removed",
            `${name}-${Date.now()}`,
          );
          await mkdir(dirname(trash), { recursive: true });
          await rename(directory, trash);
          removed.push(name);
        }
      }
      await writeManifest(options.home, [...wanted.keys()]);
      return { written, removed };
    },

    ensure,
    remove,
  };
}
