import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import {
  createHermesProfileProvisioner,
  ensureMacKeychainBridge,
  profileNameFor,
} from "../src/agents/hermes-profiles";

const SECRET = "sk-company-secret-0123456789";
const MCP_TOKEN = "bridge-token-0123456789";
const home = mkdtempSync(join(tmpdir(), "openbot-hermes-profiles-"));
const provisioner = createHermesProfileProvisioner({
  home,
  model: {
    provider: "custom",
    defaultModel: "company-model",
    baseUrl: "http://127.0.0.1:47820/v1",
  },
  mcpToken: MCP_TOKEN,
  disabledToolsets: ["terminal", "browser", "computer_use"],
  resolveApiKey: async () => SECRET,
});

const bots = [
  {
    id: "bot-a",
    name: "Ana",
    roleDescription: "Follows up with leads.",
    configureTools: ["board_create"],
    endpoint: "http://127.0.0.1:47821/ag-ui",
  },
  {
    id: "bot-b",
    name: "Bruno",
    roleDescription: "Reads the catalogue.",
    endpoint: "http://127.0.0.1:47822/ag-ui",
  },
];

afterAll(() => rmSync(home, { recursive: true, force: true }));

test("the default home multiplexes profiles and keeps the API panel on loopback", async () => {
  const result = await provisioner.sync(bots);
  expect(result).toEqual({ written: ["bot-bot-a", "bot-bot-b"], removed: [] });
  const config = parse(readFileSync(join(home, "config.yaml"), "utf8")) as {
    gateway: { multiplex_profiles: boolean };
    platforms: { api_server: { enabled: boolean } };
  };
  expect(config.gateway.multiplex_profiles).toBe(true);
  expect(config.platforms.api_server.enabled).toBe(true);
});

test("each profile has its own config, MCP bridge and 0600 key file", () => {
  const aMeta = parse(
    readFileSync(join(home, "profiles", "bot-bot-a", "profile.yaml"), "utf8"),
  ) as { description: string };
  const bMeta = parse(
    readFileSync(join(home, "profiles", "bot-bot-b", "profile.yaml"), "utf8"),
  ) as { description: string };
  expect(aMeta.description).toContain("<configure>");
  expect(bMeta.description).not.toContain("<configure>");
  const a = parse(
    readFileSync(join(home, "profiles", "bot-bot-a", "config.yaml"), "utf8"),
  ) as {
    model: Record<string, unknown>;
    agent: { disabled_toolsets: string[] };
    mcp_servers: Record<string, unknown>;
  };
  expect(a.model).toMatchObject({
    default: "company-model",
    provider: "custom",
    base_url: "http://127.0.0.1:47820/v1",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal Hermes placeholder
    api_key: "${OPENBOT_MODEL_API_KEY}",
  });
  expect(a.agent.disabled_toolsets).toEqual([
    "terminal",
    "browser",
    "computer_use",
  ]);
  expect(a.mcp_servers).toEqual({
    plataforma: {
      url: "http://127.0.0.1:47821/mcp",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal Hermes placeholder
      headers: { Authorization: "Bearer ${OPENBOT_MCP_TOKEN}" },
      trust: "full",
    },
  });
  const envPath = join(home, "profiles", "bot-bot-a", ".env");
  const env = readFileSync(envPath, "utf8");
  expect(env).toContain(`OPENBOT_MODEL_API_KEY=${SECRET}`);
  expect(env).toContain(`OPENBOT_MCP_TOKEN=${MCP_TOKEN}`);
  /*
   * The endpoint in the environment as well as in config.yaml. Hermes resolves a built-in provider's
   * route from auth, where the environment wins, so a profile with only `model.base_url` called
   * api.openai.com with this key — measured on the L1c proof, as a 401 from OpenAI.
   */
  expect(env).toMatch(/^OPENAI_BASE_URL=http:\/\/127\.0\.0\.1:47820\/v1$/m);
  expect(env).toMatch(/^API_SERVER_KEY=.+$/m);
  expect(statSync(envPath).mode & 0o777).toBe(0o600);
  expect(
    readFileSync(join(home, "profiles", "bot-bot-a", "config.yaml"), "utf8"),
  ).not.toContain(SECRET);

  const b = parse(
    readFileSync(join(home, "profiles", "bot-bot-b", "config.yaml"), "utf8"),
  ) as { mcp_servers: { plataforma: { url: string } } };
  expect(b.mcp_servers.plataforma.url).toBe("http://127.0.0.1:47822/mcp");
  expect(
    readFileSync(join(home, "profiles", "bot-bot-b", "config.yaml"), "utf8"),
  ).not.toContain("bot-a");
});

test("a profile keeps its own session data across a re-provision", async () => {
  const sessions = join(home, "profiles", "bot-bot-a", "sessions");
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, "a.json"), '{"private":"a"}');
  await provisioner.ensure(bots[0] as (typeof bots)[number]);
  expect(readFileSync(join(sessions, "a.json"), "utf8")).toContain("private");
  expect(existsSync(join(home, "profiles", "bot-bot-b", "sessions"))).toBe(
    false,
  );
});

test("removing a Bot removes only its managed profile", async () => {
  await provisioner.sync([bots[1] as (typeof bots)[number]]);
  expect(existsSync(join(home, "profiles", "bot-bot-a"))).toBe(false);
  expect(existsSync(join(home, "profiles", "bot-bot-b", "config.yaml"))).toBe(
    true,
  );
});

test("a name is a stable, safe profile id", () => {
  expect(profileNameFor("bot-a")).toBe("bot-bot-a");
  expect(profileNameFor("A B/../../etc")).toBe("bot-a-b-etc");
  expect(profileNameFor("A B/../../etc")).toBe(profileNameFor("A B/../../etc"));
});

test("OAuth profiles require a connected pool and do not copy an API key", async () => {
  const bot = bots[1] as (typeof bots)[number];
  let connected = false;
  const oauth = createHermesProfileProvisioner({
    home,
    model: {
      provider: "openai-codex",
      defaultModel: "fake",
      authMode: "oauth",
    },
    mcpToken: MCP_TOKEN,
    disabledToolsets: [],
    resolveApiKey: async () => {
      throw new Error("API key must not be read");
    },
    hasOAuthCredential: async (provider) =>
      provider === "openai-codex" && connected,
  });
  await expect(oauth.ensure(bot)).rejects.toThrow(
    "model account is not connected",
  );
  connected = true;
  await oauth.ensure(bot);
  const path = join(home, "profiles", "bot-bot-b");
  const env = readFileSync(join(path, ".env"), "utf8");
  const config = parse(readFileSync(join(path, "config.yaml"), "utf8"));
  expect(env).not.toContain(SECRET);
  expect(env).not.toContain("OPENBOT_MODEL_API_KEY");
  expect(config.model).toEqual({ default: "fake", provider: "openai-codex" });
  connected = false;
  await expect(oauth.ensure(bot)).rejects.toThrow(
    "model account is not connected",
  );
});

test("a Bot on the Claude Plan gets its own account folders and writes no credential", async () => {
  /*
   * The Claude Plan is a per-Bot pick (D2/B4): the profile points at the folders of the account the
   * Bot chose, installs the adapter once, and never copies a token into its `.env`. Two Bots on two
   * different accounts must never share a CLAUDE_CONFIG_DIR.
   */
  const claudeHome = mkdtempSync(join(tmpdir(), "openbot-hermes-claude-"));
  const accountsRoot = join(claudeHome, "claude-code");
  const accountA = join(accountsRoot, "acc-a");
  const accountB = join(accountsRoot, "acc-b");
  const keychain = join(claudeHome, "user-keychains");
  mkdirSync(join(accountA, "auth"), { recursive: true, mode: 0o700 });
  mkdirSync(join(accountA, "home"), { recursive: true, mode: 0o700 });
  mkdirSync(join(accountB, "auth"), { recursive: true, mode: 0o700 });
  mkdirSync(join(accountB, "home"), { recursive: true, mode: 0o700 });
  mkdirSync(keychain, { recursive: true, mode: 0o700 });
  const binary = join(claudeHome, "claude");
  writeFileSync(binary, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const sha256 = createHash("sha256")
    .update(readFileSync(binary))
    .digest("hex");
  const claude = createHermesProfileProvisioner({
    home: claudeHome,
    model: { provider: "openai", defaultModel: "company-model" },
    mcpToken: MCP_TOKEN,
    disabledToolsets: ["terminal"],
    resolveApiKey: async () => {
      throw new Error("Claude Code must not read an API key");
    },
    claudeCode: {
      acpCommand: "/opt/claude-agent-acp",
      claudeExecutable: binary,
      sha256,
      pluginSource: join(
        import.meta.dir,
        "..",
        "scripts",
        "hermes-claude-code-plugin",
      ),
      authDir: join(accountsRoot, "operator", "auth"),
      homeDir: join(accountsRoot, "operator", "home"),
      authDirFor: (accountId) => join(accountsRoot, accountId, "auth"),
      homeDirFor: (accountId) => join(accountsRoot, accountId, "home"),
      platform: "darwin",
      keychainDir: keychain,
    },
  });
  try {
    const [ana, bruno] = bots as [(typeof bots)[0], (typeof bots)[0]];
    await claude.sync([
      { ...ana, claudeCode: true, claudeCodeAccountId: "acc-a" },
      { ...bruno, claudeCode: true, claudeCodeAccountId: "acc-b" },
    ]);
    const envOf = (botId: string) =>
      readFileSync(
        join(claudeHome, "profiles", `bot-${botId}`, ".env"),
        "utf8",
      );
    const configOf = (botId: string) =>
      parse(
        readFileSync(
          join(claudeHome, "profiles", `bot-${botId}`, "config.yaml"),
          "utf8",
        ),
      ) as {
        model: Record<string, unknown>;
        auth: { adopt_external_logins: boolean };
        auxiliary?: { title_generation?: Record<string, unknown> };
      };
    for (const [botId, account] of [
      ["bot-a", accountA],
      ["bot-b", accountB],
    ] as const) {
      const config = configOf(botId);
      expect(config.model.provider).toBe("claude-code-acp");
      expect(config.auth.adopt_external_logins).toBe(false);
      // No model call to name a session, and the name Hermes derives locally is kept (#479).
      expect(config.auxiliary?.title_generation).toEqual({
        model_upgrade_enabled: false,
      });
      const env = envOf(botId);
      expect(env).toContain(`CLAUDE_CONFIG_DIR=${join(account, "auth")}`);
      expect(env).toContain(`HERMES_CLAUDE_CODE_HOME=${join(account, "home")}`);
      expect(env).toContain(`CLAUDE_CODE_EXECUTABLE=${binary}`);
      for (const forbidden of [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_TOKEN",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "OPENBOT_MODEL_API_KEY",
      ])
        expect(env).not.toContain(forbidden);
    }
    // Two accounts, two homes: neither profile may carry the other's folder.
    expect(envOf("bot-a")).not.toContain(accountB);
    expect(envOf("bot-b")).not.toContain(accountA);
    const plugin = join(
      claudeHome,
      "plugins",
      "model-providers",
      "claude-code-acp",
    );
    expect(existsSync(join(plugin, "__init__.py"))).toBe(true);
    expect(existsSync(join(plugin, "plugin.yaml"))).toBe(true);
    expect(statSync(join(accountA, "auth")).mode & 0o777).toBe(0o700);
    expect(statSync(join(accountA, "home")).mode & 0o777).toBe(0o700);
    const library = join(accountA, "home", "Library");
    expect(statSync(library).mode & 0o777).toBe(0o700);
    expect(lstatSync(join(library, "Keychains")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(library, "Keychains"))).toBe(keychain);

    // A profile that names no account uses the operator's own folders.
    await claude.sync([{ ...ana, claudeCode: true }]);
    expect(envOf("bot-a")).toContain(
      `CLAUDE_CONFIG_DIR=${join(accountsRoot, "operator", "auth")}`,
    );

    mkdirSync(join(claudeHome, "home", ".claude"), { recursive: true });
    writeFileSync(
      join(claudeHome, "home", ".claude", ".credentials.json"),
      "{}",
    );
    await expect(
      claude.ensure({
        ...bruno,
        claudeCode: true,
        claudeCodeAccountId: "acc-b",
      }),
    ).rejects.toThrow("gateway HOME");
    rmSync(join(claudeHome, "home", ".claude"), {
      recursive: true,
      force: true,
    });

    // No Bot on the Plan: the adapter is removed again.
    const api = createHermesProfileProvisioner({
      home: claudeHome,
      model: {
        provider: "custom",
        defaultModel: "company-model",
        baseUrl: "http://127.0.0.1:47820/v1",
      },
      mcpToken: MCP_TOKEN,
      disabledToolsets: [],
      resolveApiKey: async () => SECRET,
    });
    await api.sync([bruno]);
    expect(existsSync(plugin)).toBe(false);
  } finally {
    rmSync(claudeHome, { recursive: true, force: true });
  }
});

test("a non-macOS provisioner does not invent a Library or Keychains link", async () => {
  const base = mkdtempSync(join(tmpdir(), "openbot-hermes-no-keychain-"));
  const authDir = join(base, "claude-code-auth");
  const cleanHome = join(base, "claude-code-home");
  mkdirSync(authDir, { recursive: true, mode: 0o700 });
  mkdirSync(cleanHome, { recursive: true, mode: 0o700 });
  const binary = join(base, "claude");
  writeFileSync(binary, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const sha256 = createHash("sha256")
    .update(readFileSync(binary))
    .digest("hex");
  try {
    const linux = createHermesProfileProvisioner({
      home: base,
      model: { provider: "openai", defaultModel: "company-model" },
      mcpToken: MCP_TOKEN,
      disabledToolsets: ["terminal"],
      resolveApiKey: async () => {
        throw new Error("Claude Code must not read an API key");
      },
      claudeCode: {
        acpCommand: "/opt/claude-agent-acp",
        claudeExecutable: binary,
        sha256,
        pluginSource: join(
          import.meta.dir,
          "..",
          "scripts",
          "hermes-claude-code-plugin",
        ),
        authDir,
        homeDir: cleanHome,
        platform: "linux",
      },
    });
    await linux.sync([
      { ...(bots[1] as (typeof bots)[number]), claudeCode: true },
    ]);
    expect(existsSync(join(cleanHome, "Library"))).toBe(false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the macOS Keychain bridge is a 0700 Library with a link to the real Keychains", async () => {
  const base = mkdtempSync(join(tmpdir(), "openbot-hermes-keychain-"));
  const homeDir = join(base, "home");
  const keychains = join(base, "user", "Library", "Keychains");
  mkdirSync(keychains, { recursive: true, mode: 0o700 });
  try {
    await ensureMacKeychainBridge(homeDir, keychains);
    const library = join(homeDir, "Library");
    const link = join(library, "Keychains");
    expect(statSync(library).mode & 0o777).toBe(0o700);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(keychains);

    // Running again keeps the same link, and a stale link is corrected.
    await ensureMacKeychainBridge(homeDir, keychains);
    expect(readlinkSync(link)).toBe(keychains);
    const elsewhere = join(base, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    rmSync(link, { force: true });
    symlinkSync(elsewhere, link, "dir");
    await ensureMacKeychainBridge(homeDir, keychains);
    expect(readlinkSync(link)).toBe(keychains);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a real directory where the Keychain link belongs is refused, not deleted", async () => {
  const base = mkdtempSync(join(tmpdir(), "openbot-hermes-keychain-refuse-"));
  const homeDir = join(base, "home");
  const keychains = join(base, "user", "Library", "Keychains");
  mkdirSync(keychains, { recursive: true, mode: 0o700 });
  const link = join(homeDir, "Library", "Keychains");
  mkdirSync(link, { recursive: true });
  try {
    await expect(ensureMacKeychainBridge(homeDir, keychains)).rejects.toThrow(
      "is not a symlink",
    );
    expect(lstatSync(link).isDirectory()).toBe(true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

/*
 * A Bot's first message must reach its profile, not wait for the gateway's own rescan (up to 30
 * seconds on the L1c proof, where the same Bot errored at once and answered 32 seconds later with
 * nothing changed). Writing a profile asks the gateway to serve it, over its control socket.
 */
test("writing a profile asks the running gateway to serve it now", async () => {
  const base = mkdtempSync(join(tmpdir(), "openbot-hermes-rescan-"));
  const socketPath = join(base, "gateway.sock");
  const asks: string[] = [];
  const server = createServer((socket) => {
    socket.on("data", (chunk) => {
      asks.push(chunk.toString());
      socket.end('{"ok":true,"protocol":1,"result":{}}\n');
    });
  });
  await new Promise<void>((ready) => server.listen(socketPath, ready));
  try {
    const provisioner = createHermesProfileProvisioner({
      home: base,
      model: {
        provider: "custom",
        defaultModel: "company-model",
        baseUrl: "http://127.0.0.1:47820/v1",
      },
      mcpToken: MCP_TOKEN,
      disabledToolsets: [],
      resolveApiKey: async () => SECRET,
    });
    await provisioner.ensure({
      id: "bot-rescan",
      name: "Rita",
      roleDescription: "Answers.",
      endpoint: "http://127.0.0.1:47821/ag-ui",
    });
    // The ask goes out beside the write, so give the socket a moment to see it.
    for (let attempt = 0; attempt < 100 && asks.length === 0; attempt += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(asks.length).toBeGreaterThan(0);
    const verb = JSON.parse(asks[0] ?? "{}");
    expect(verb.verb).toBe("rescan-profiles");
  } finally {
    await new Promise<void>((closed) => server.close(() => closed()));
    rmSync(base, { recursive: true, force: true });
  }
});

test("a gateway that is not running does not fail the Bot's creation", async () => {
  const base = mkdtempSync(join(tmpdir(), "openbot-hermes-no-gateway-"));
  try {
    const provisioner = createHermesProfileProvisioner({
      home: base,
      model: {
        provider: "custom",
        defaultModel: "company-model",
        baseUrl: "http://127.0.0.1:47820/v1",
      },
      mcpToken: MCP_TOKEN,
      disabledToolsets: [],
      resolveApiKey: async () => SECRET,
    });
    // No gateway.sock in `base`: the ensure still resolves.
    await expect(
      provisioner.ensure({
        id: "bot-no-gateway",
        name: "Nina",
        roleDescription: "Answers.",
        endpoint: "http://127.0.0.1:47821/ag-ui",
      }),
    ).resolves.toBe("bot-bot-no-gateway");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a Bot on the Antigravity Plan gets its own account folders and no Google key", async () => {
  const planHome = mkdtempSync(join(tmpdir(), "openbot-hermes-antigravity-"));
  const accountA = join(planHome, "antigravity-plan", "accounts", "acc-a");
  const accountB = join(planHome, "antigravity-plan", "accounts", "acc-b");
  for (const account of [accountA, accountB])
    for (const folder of ["home", "app", "gemini"])
      mkdirSync(join(account, folder), { recursive: true, mode: 0o700 });
  const binary = join(planHome, "antigravity");
  writeFileSync(binary, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const sha256 = createHash("sha256")
    .update(readFileSync(binary))
    .digest("hex");
  const signedIn = new Set(["acc-a"]);
  const plan = createHermesProfileProvisioner({
    home: planHome,
    model: { provider: "openai", defaultModel: "company-model" },
    mcpToken: MCP_TOKEN,
    disabledToolsets: ["terminal"],
    resolveApiKey: async () => {
      throw new Error("Antigravity must not read an API key");
    },
    antigravityPlan: {
      executable: binary,
      sha256,
      pluginSource: join(
        import.meta.dir,
        "..",
        "scripts",
        "hermes-antigravity-plugin",
      ),
      homeDirFor: (accountId) =>
        join(planHome, "antigravity-plan", "accounts", accountId, "home"),
      appDataDirFor: (accountId) =>
        join(planHome, "antigravity-plan", "accounts", accountId, "app"),
      geminiDirFor: (accountId) =>
        join(planHome, "antigravity-plan", "accounts", accountId, "gemini"),
      hasLogin: async (accountId) => signedIn.has(accountId),
    },
  });
  try {
    const [ana, bruno] = bots as [(typeof bots)[0], (typeof bots)[0]];
    await plan.sync([
      { ...ana, antigravityPlan: true, antigravityPlanAccountId: "acc-a" },
    ]);
    const config = parse(
      readFileSync(
        join(planHome, "profiles", "bot-bot-a", "config.yaml"),
        "utf8",
      ),
    ) as {
      model: Record<string, unknown>;
      auth: { adopt_external_logins: boolean };
    };
    expect(config.model.provider).toBe("antigravity-acp");
    expect(config.auth.adopt_external_logins).toBe(false);
    const env = readFileSync(
      join(planHome, "profiles", "bot-bot-a", ".env"),
      "utf8",
    );
    expect(env).toContain(`HERMES_ANTIGRAVITY_HOME=${join(accountA, "home")}`);
    expect(env).toContain(
      `HERMES_ANTIGRAVITY_APP_DATA_DIR=${join(accountA, "app")}`,
    );
    expect(env).toContain(
      `HERMES_ANTIGRAVITY_GEMINI_DIR=${join(accountA, "gemini")}`,
    );
    expect(env).toContain(`HERMES_ANTIGRAVITY_COMMAND=${binary}`);
    for (const forbidden of [
      "GEMINI_API_KEY",
      "GOOGLE_API_KEY",
      "OPENBOT_MODEL_API_KEY",
      "ANTHROPIC_API_KEY",
    ])
      expect(env).not.toContain(forbidden);
    const plugin = join(
      planHome,
      "plugins",
      "model-providers",
      "antigravity-acp",
    );
    expect(existsSync(join(plugin, "__init__.py"))).toBe(true);
    expect(existsSync(join(plugin, "plugin.yaml"))).toBe(true);

    await expect(
      plan.ensure({
        ...bruno,
        antigravityPlan: true,
        antigravityPlanAccountId: "acc-b",
      }),
    ).rejects.toThrow("not signed in");

    const api = createHermesProfileProvisioner({
      home: planHome,
      model: {
        provider: "custom",
        defaultModel: "company-model",
        baseUrl: "http://127.0.0.1:47820/v1",
      },
      mcpToken: MCP_TOKEN,
      disabledToolsets: [],
      resolveApiKey: async () => SECRET,
    });
    await api.sync([bruno]);
    expect(existsSync(plugin)).toBe(false);
  } finally {
    rmSync(planHome, { recursive: true, force: true });
  }
});
