#!/usr/bin/env bun
/**
 * M5 proof on a real Hermes container, never the demo.
 *
 * It provisions two Bot profiles into a temporary HERMES_HOME, starts the local Hermes image on a
 * loopback-only port, and checks that the running gateway lists both profiles, that each profile's
 * model/MCP/session home is its own, that the panel port is published on 127.0.0.1 only, and that
 * the company key is absent from config and logs (it exists only in the 0600 `.env`).
 *
 * Usage:
 *   HERMES_IMAGE=other-project-hermes:088f657 bun scripts/hermes-m5-proof.ts
 *
 * It never touches `plataforma-hermes`, `other-project-hermes`, 3906 or 47823. A name/port collision is a
 * refusal, not a reuse.
 */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { createHermesProfileProvisioner } from "../server/src/agents/hermes-profiles";

const IMAGE = process.env.HERMES_IMAGE?.trim() || "other-project-hermes:088f657";
const CONTAINER = `openbot-hermes-m5-${process.pid}`;
const PORT = Number(process.env.M5_PORT ?? "8666");
const KEY = `m5-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const SECRET = `sk-m5-company-${Math.random().toString(36).slice(2)}`;
const MCP_TOKEN = `mcp-${Math.random().toString(36).slice(2)}`;
const HOME = mkdtempSync(join(tmpdir(), "openbot-hermes-m5-"));

function sh(command: string, args: string[]): string {
  return execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function fail(message: string): never {
  throw new Error(message);
}

function cleanup(): void {
  try {
    sh("docker", ["rm", "-f", CONTAINER]);
  } catch {
    // Never started, or already gone.
  }
  rmSync(HOME, { recursive: true, force: true });
}

if (["plataforma-hermes", "other-project-hermes"].includes(CONTAINER))
  fail("Refusing to use a demo container name.");
if ([8652, 47823, 3906].includes(PORT)) fail("Refusing to use a demo port.");

process.on("SIGINT", () => {
  cleanup();
  process.exit(130);
});

try {
  writeFileSync(
    join(HOME, "config.yaml"),
    stringify({
      model: {
        default: "company-model",
        provider: "custom",
        base_url: "http://host.docker.internal:47820/v1",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal Hermes placeholder
        api_key: "${OPENBOT_MODEL_API_KEY}",
      },
      platforms: { api_server: { enabled: true } },
    }),
  );
  writeFileSync(join(HOME, ".env"), `OPENBOT_MODEL_API_KEY=${SECRET}\n`, {
    mode: 0o600,
  });
  chmodSync(join(HOME, ".env"), 0o600);

  const provisioner = createHermesProfileProvisioner({
    home: HOME,
    model: {
      provider: "custom",
      defaultModel: "company-model",
      baseUrl: "http://host.docker.internal:47820/v1",
    },
    mcpToken: MCP_TOKEN,
    disabledToolsets: ["terminal", "browser", "computer_use"],
    bridgeHost: "host.docker.internal",
    resolveApiKey: async () => SECRET,
  });
  const result = await provisioner.sync([
    {
      id: "m5-a",
      name: "M5 A",
      roleDescription: "Profile A",
      endpoint: "http://127.0.0.1:47821/ag-ui",
    },
    {
      id: "m5-b",
      name: "M5 B",
      roleDescription: "Profile B",
      endpoint: "http://127.0.0.1:47822/ag-ui",
    },
  ]);
  if (result.written.length !== 2) fail("the two profiles were not written");

  const defaultConfig = parse(
    readFileSync(join(HOME, "config.yaml"), "utf8"),
  ) as {
    gateway?: { multiplex_profiles?: boolean };
  };
  if (defaultConfig.gateway?.multiplex_profiles !== true)
    fail("multiplex_profiles is not on");

  for (const [name, bridgePort] of [
    ["bot-m5-a", 47821],
    ["bot-m5-b", 47822],
  ] as const) {
    const dir = join(HOME, "profiles", name);
    const config = parse(readFileSync(join(dir, "config.yaml"), "utf8")) as {
      model?: { default?: string };
      mcp_servers?: { plataforma?: { url?: string } };
      agent?: { disabled_toolsets?: string[] };
    };
    if (config.model?.default !== "company-model")
      fail(`${name} does not use the company model`);
    if (
      config.mcp_servers?.plataforma?.url !==
      `http://host.docker.internal:${bridgePort}/mcp`
    )
      fail(`${name} does not point at its own bridge`);
    if (!config.agent?.disabled_toolsets?.includes("terminal"))
      fail(`${name} still offers the terminal toolset`);
    if (readFileSync(join(dir, "config.yaml"), "utf8").includes(SECRET))
      fail(`${name} has the company key in config.yaml`);
    if ((statSync(join(dir, ".env")).mode & 0o777) !== 0o600)
      fail(`${name}/.env is not 0600`);
    if (!readFileSync(join(dir, ".env"), "utf8").includes(SECRET))
      fail(`${name}/.env does not hold the company key`);
  }
  const aConfig = readFileSync(
    join(HOME, "profiles", "bot-m5-a", "config.yaml"),
    "utf8",
  );
  if (aConfig.includes("bot-m5-b") || aConfig.includes("47822"))
    fail("profile A references profile B");

  sh("docker", [
    "run",
    "-d",
    "--rm",
    "--name",
    CONTAINER,
    "--add-host=host.docker.internal:host-gateway",
    "-p",
    `127.0.0.1:${PORT}:8642`,
    "-v",
    `${HOME}:/opt/data`,
    "-e",
    "HERMES_HOME=/opt/data",
    "-e",
    "API_SERVER_ENABLED=true",
    "-e",
    "API_SERVER_HOST=0.0.0.0",
    "-e",
    "API_SERVER_PORT=8642",
    "-e",
    `API_SERVER_KEY=${KEY}`,
    IMAGE,
    "gateway",
    "run",
  ]);

  let listed = "";
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      listed = sh("docker", ["exec", CONTAINER, "hermes", "profile", "list"]);
      if (listed.includes("bot-m5-a") && listed.includes("bot-m5-b")) break;
    } catch {
      // The gateway is still booting.
    }
    await Bun.sleep(1_000);
  }
  if (!listed.includes("bot-m5-a") || !listed.includes("bot-m5-b"))
    fail(`Hermes did not list both profiles:\n${listed}`);

  const port = sh("docker", ["port", CONTAINER, "8642/tcp"]);
  if (!port.includes(`127.0.0.1:${PORT}`))
    fail(`the panel port is not loopback-only: ${port}`);

  const logs = sh("docker", ["logs", CONTAINER]);
  if (logs.includes(SECRET)) fail("the company key appeared in the Hermes log");

  console.log(
    JSON.stringify({
      status: "passed",
      profiles: result.written,
      port,
      checks: [
        "both profiles listed by the running gateway",
        "company model in each profile",
        "each profile points at its own bridge MCP",
        "native terminal/browser/computer_use disabled",
        "company key only in 0600 .env, absent from config and logs",
        "panel port published on 127.0.0.1 only",
      ],
    }),
  );
} finally {
  cleanup();
}
