import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Where each pool provider's OpenAI-compatible chat endpoint lives. Fixed here, never taken from a
 * request or from the pool: a profile cannot choose where its key is sent. These are the same hosts
 * the key checks probe (validation.ts).
 */
export const PROXY_UPSTREAMS: Readonly<Record<string, string>> = {
  openrouter: "https://openrouter.ai/api/v1",
  deepseek: "https://api.deepseek.com/v1",
  groq: "https://api.groq.com/openai/v1",
  mistral: "https://api.mistral.ai/v1",
  xai: "https://api.x.ai/v1",
  // The subscription token is accepted on the same xAI API base as a key.
  "xai-oauth": "https://api.x.ai/v1",
  "openai-api": "https://api.openai.com/v1",
  // Anthropic Messages: the proxy adds /messages to this base (its /v1 is already here).
  anthropic: "https://api.anthropic.com/v1",
  // OpenCode Go: the base Hermes registers, the same one the key probe and the quota read use.
  "opencode-go": "https://opencode.ai/zen/go/v1",
  // CommandCode's key speaks the OpenAI-compatible chat line; the same base the key probe uses.
  commandcode: "https://api.commandcode.ai/provider/v1",
  // Qwen's OAuth portal: the endpoint Hermes' own Qwen CLI login gives it (OpenAI-compatible).
  "qwen-oauth": "https://portal.qwen.ai/v1",
  // Z.AI's OpenAI-compatible endpoint, the one Hermes' provider registry names.
  zai: "https://api.z.ai/api/paas/v4",
  // Moonshot/Kimi's OpenAI-compatible endpoint. A Kimi Code key is redirected by Hermes to
  // api.kimi.com/coding; the proxy's fixed upstream is the public one (see the report).
  "kimi-coding": "https://api.moonshot.ai/v1",
  // Nous Portal's inference API, OpenAI-compatible and Bearer-authenticated.
  nous: "https://inference-api.nousresearch.com/v1",
  // MiniMax's Anthropic-compatible endpoint. The /v1 is here because the proxy appends /messages.
  "minimax-oauth": "https://api.minimax.io/anthropic/v1",
  // OpenAI's Codex backend: Responses API, with the ChatGPT account's headers from the token.
  "openai-codex": "https://chatgpt.com/backend-api/codex",
};

/**
 * Providers whose SDK adds /v1/... itself, so the base URL a Bot is given stops before /v1. Anthropic's
 * SDK builds /v1/messages from the base, so its base is the proxy's root for the profile.
 */
const SDK_BASE_IS_ROOT = new Set(["anthropic"]);

export const PROXY_TOKEN_FILE = "openbot-proxy-token";
export const PROXY_UPSTREAMS_FILE = "openbot-proxy-upstreams.json";
export const PROXY_PORT_FILE = "proxy.port";

export type ProxyProcess = {
  port: number;
  kill: () => void;
  exited: Promise<number>;
};

export type ProxySpawnInput = {
  home: string;
  python: string;
  source: string;
  script: string;
  tokenFile: string;
  upstreamsFile: string;
  idleSeconds: number;
  /** The scope's saved port, or 0 for a fresh one. */
  port?: number;
};

export type ProxyHandle = {
  port: number;
  /** True when a saved port was taken and the proxy came back on another one. */
  portChanged: boolean;
  /**
   * The base URL for one provider's chat endpoint, optionally for one Bot (so its calls are
   * attributed to that Bot in the ledger): http://127.0.0.1:4711/p/openai-api/b/<bot>/v1
   */
  /**
   * With `account` (a pool entry id), the path names that one account: `/p/<provider>/a/<account>/b/<bot>/v1`.
   * The proxy then answers from that account only and never moves the call to another one.
   */
  baseUrlFor: (provider: string, botId?: string, account?: string) => string;
  token: string;
};

const BOT_SEGMENT = /^[A-Za-z0-9_.-]{1,64}$/;
const ACCOUNT_SEGMENT = /^[A-Za-z0-9_.:-]{1,128}$/;

/**
 * One proxy per profile, started on demand and stopped by its own idle timer. The token lives in a
 * 0600 file in the profile home and is reused across restarts, so a configured profile keeps working.
 * It is never put in an environment variable or an argument list.
 */
export function createProfileProxySupervisor(options: {
  python: string;
  source: string;
  script: string;
  spawn: (input: ProxySpawnInput) => Promise<ProxyProcess>;
  idleSeconds?: number;
  /** How long a scope with no active run stays up. The Python idle is only a safety net. */
  idleMs?: number;
  /** How long a run lease survives without a terminal event, so a crashed run cannot pin a proxy. */
  runLeaseMs?: number;
  /** Injectable for tests; defaults to the wall clock. */
  now?: () => number;
}) {
  const running = new Map<string, ProxyProcess>();
  /** One start per profile at a time (#559): six accounts asking together start one process. */
  const starting = new Map<string, Promise<ProxyHandle>>();
  const lastUsed = new Map<string, number>();
  const activeRuns = new Map<string, { count: number; expiresAt: number }>();
  const idleSeconds = options.idleSeconds ?? 600;
  const idleMs = options.idleMs ?? 15 * 60_000;
  const runLeaseMs = options.runLeaseMs ?? 2 * 60 * 60_000;
  const now = options.now ?? Date.now;

  async function ensure(ownerKey: string, home: string): Promise<ProxyHandle> {
    /*
     * SINGLE FLIGHT PER PROFILE (#559). `ensure` was called once per account listing, and every
     * caller that arrived before the first process was recorded spawned its own. They raced for
     * the saved port, failed, retried on a fresh one, and the "parallel" listings came out one
     * after the other. One promise per profile is what makes the callers share a proxy.
     */
    const pending = starting.get(ownerKey);
    if (pending) return pending;
    const task = ensureOnce(ownerKey, home);
    starting.set(ownerKey, task);
    try {
      return await task;
    } finally {
      if (starting.get(ownerKey) === task) starting.delete(ownerKey);
    }
  }

  async function ensureOnce(
    ownerKey: string,
    home: string,
  ): Promise<ProxyHandle> {
    if (!home.startsWith("/")) throw new Error("proxy_home_not_absolute");
    await mkdir(home, { recursive: true, mode: 0o700 });
    await chmod(home, 0o700);
    if ((await lstat(home)).isSymbolicLink())
      throw new Error("proxy_home_symlink");
    const tokenFile = join(home, PROXY_TOKEN_FILE);
    const token = await loadOrCreateToken(tokenFile);
    const upstreamsFile = join(home, PROXY_UPSTREAMS_FILE);
    await writeFile(upstreamsFile, JSON.stringify(PROXY_UPSTREAMS), {
      mode: 0o600,
    });
    await chmod(upstreamsFile, 0o600);

    let current = running.get(ownerKey);
    let portChanged = false;
    if (!current) {
      const savedPort = await readSavedPort(join(home, PROXY_PORT_FILE));
      let started: ProxyProcess;
      try {
        started = await options.spawn({
          home,
          python: options.python,
          source: options.source,
          script: options.script,
          tokenFile,
          upstreamsFile,
          idleSeconds,
          ...(savedPort === undefined ? {} : { port: savedPort }),
        });
      } catch (error) {
        /*
         * A saved port can be taken by something else. Fall back to a fresh one, record it and say
         * so: the caller re-renders the profiles that point at the old address.
         */
        if (savedPort === undefined) throw error;
        started = await options.spawn({
          home,
          python: options.python,
          source: options.source,
          script: options.script,
          tokenFile,
          upstreamsFile,
          idleSeconds,
          port: 0,
        });
        portChanged = true;
      }
      if (started.port !== savedPort)
        await writeSavedPort(join(home, PROXY_PORT_FILE), started.port);
      running.set(ownerKey, started);
      void started.exited.then(() => {
        if (running.get(ownerKey) === started) running.delete(ownerKey);
      });
      current = started;
      portChanged = savedPort !== undefined && started.port !== savedPort;
    }
    lastUsed.set(ownerKey, now());
    const port = current.port;
    return {
      port,
      portChanged,
      token,
      baseUrlFor: (provider: string, botId?: string, account?: string) => {
        if (botId !== undefined && !BOT_SEGMENT.test(botId))
          throw new Error("proxy_bot_id_invalid");
        if (account !== undefined) {
          // An account is only ever named for one Bot: the proxy route that takes it has a Bot segment.
          if (botId === undefined) throw new Error("proxy_account_needs_bot");
          if (!ACCOUNT_SEGMENT.test(account))
            throw new Error("proxy_account_invalid");
        }
        const root = SDK_BASE_IS_ROOT.has(provider) ? "" : "/v1";
        if (botId === undefined)
          return `http://127.0.0.1:${port}/p/${provider}${root}`;
        const accountPath = account === undefined ? "" : `/a/${account}`;
        return `http://127.0.0.1:${port}/p/${provider}${accountPath}/b/${botId}${root}`;
      },
    };
  }

  function stop(ownerKey: string): boolean {
    lastUsed.delete(ownerKey);
    activeRuns.delete(ownerKey);
    const process = running.get(ownerKey);
    if (!process) return false;
    running.delete(ownerKey);
    process.kill();
    return true;
  }

  /**
   * A run that has its model route through this scope. The lease keeps the proxy alive even during a
   * slow tool call, when no model request arrives for a while.
   */
  function beginRun(ownerKey: string): () => void {
    const at = now();
    lastUsed.set(ownerKey, at);
    const current = activeRuns.get(ownerKey);
    if (current && current.expiresAt > at) {
      current.count += 1;
      current.expiresAt = at + runLeaseMs;
    } else {
      activeRuns.set(ownerKey, { count: 1, expiresAt: at + runLeaseMs });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const entry = activeRuns.get(ownerKey);
      if (!entry) return;
      lastUsed.set(ownerKey, now());
      entry.count -= 1;
      if (entry.count <= 0) activeRuns.delete(ownerKey);
    };
  }

  /**
   * Stop scopes that have no active run and no request for `idleMs`. Called by a timer in the
   * server; tests call it with their own clock.
   */
  function sweep(at = now()): string[] {
    const stopped: string[] = [];
    for (const [ownerKey, process] of [...running]) {
      const active = activeRuns.get(ownerKey);
      if (active) {
        if (active.expiresAt > at) continue;
        activeRuns.delete(ownerKey);
      }
      const last = lastUsed.get(ownerKey) ?? 0;
      if (at - last < idleMs) continue;
      running.delete(ownerKey);
      lastUsed.delete(ownerKey);
      process.kill();
      stopped.push(ownerKey);
    }
    return stopped;
  }

  /**
   * Kill the scope's proxy (if any) and start a new one. Used when it stopped answering: the next
   * request must not reach a dead process, and the address it comes back on is the one provisioned.
   */
  async function restart(ownerKey: string, home: string): Promise<ProxyHandle> {
    const current = running.get(ownerKey);
    if (current) {
      running.delete(ownerKey);
      current.kill();
    }
    return ensure(ownerKey, home);
  }

  return {
    ensure,
    restart,
    stop,
    beginRun,
    sweep,
    isRunning: (ownerKey: string) => running.has(ownerKey),
    /** The port the scope's running proxy listens on, or undefined when none is running. */
    portOf: (ownerKey: string): number | undefined =>
      running.get(ownerKey)?.port,
  };
}

async function readSavedPort(path: string): Promise<number | undefined> {
  try {
    const value = Number((await readFile(path, "utf8")).trim());
    return Number.isInteger(value) && value > 0 && value <= 65_535
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

async function writeSavedPort(path: string, port: number): Promise<void> {
  await writeFile(path, `${port}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
}

async function loadOrCreateToken(path: string): Promise<string> {
  try {
    const existing = (await readFile(path, "utf8")).trim();
    if (existing.length >= 32) {
      await chmod(path, 0o600);
      return existing;
    }
  } catch {
    // No token yet: create one below.
  }
  const token = randomBytes(32).toString("base64url");
  await writeFile(path, token, { mode: 0o600, flag: "w" });
  await chmod(path, 0o600);
  return token;
}

/**
 * The real spawner: runs hermes-profile-proxy.py with -I and a minimal environment, and waits for its
 * one ready line. Stdout is read only up to that line; the rest is drained so the child never blocks.
 */
export async function spawnProfileProxy(
  input: ProxySpawnInput,
): Promise<ProxyProcess> {
  const child = Bun.spawn([input.python, "-I", input.script], {
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: input.home,
      HERMES_HOME: input.home,
      HERMES_DISABLE_LAZY_INSTALLS: "1",
      OPENBOT_PROXY_SOURCE: input.source,
      OPENBOT_PROXY_TOKEN_FILE: input.tokenFile,
      OPENBOT_PROXY_UPSTREAMS: input.upstreamsFile,
      OPENBOT_PROXY_PORT: String(input.port ?? 0),
      OPENBOT_PROXY_IDLE_SECONDS: String(input.idleSeconds),
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("proxy_not_ready"));
    }, 20_000);
    const pump = async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const index = buffer.indexOf("\n");
          if (index >= 0) {
            const line = buffer.slice(0, index);
            try {
              const event = JSON.parse(line) as {
                event?: unknown;
                port?: unknown;
              };
              if (event.event === "ready" && typeof event.port === "number") {
                clearTimeout(timer);
                resolve(event.port);
                return;
              }
            } catch {
              // Not our protocol: keep waiting for the ready line.
            }
            buffer = buffer.slice(index + 1);
          }
        }
        clearTimeout(timer);
        reject(new Error("proxy_exited_before_ready"));
      } catch {
        clearTimeout(timer);
        reject(new Error("proxy_not_ready"));
      }
    };
    void pump();
  });
  // Drain the rest so the child never blocks on a full pipe.
  void (async () => {
    try {
      for (;;) {
        const { done } = await reader.read();
        if (done) break;
      }
    } catch {
      // The child has gone away.
    }
  })();
  return {
    port,
    kill: () => child.kill(),
    exited: child.exited,
  };
}
