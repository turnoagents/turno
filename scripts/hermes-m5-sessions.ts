#!/usr/bin/env bun
/**
 * M5 session-isolation proof: two real runs through one Hermes gateway, each on its own profile,
 * with a fake model and stub MCP servers. It proves the sessions land in separate profile state
 * databases and that neither profile's catalogue of sessions contains the other's.
 *
 * This is the deeper half of M5. `hermes-m5-proof.ts` proves the profiles and the panel; this one
 * proves a run and its session boundary. It never touches the demo.
 */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { createHermesProfileProvisioner } from "../server/src/agents/hermes-profiles";

const IMAGE = process.env.HERMES_IMAGE?.trim() || "other-project-hermes:088f657";
const CONTAINER = `openbot-hermes-m5-sessions-${process.pid}`;
const PORT = Number(process.env.M5_SESSION_PORT ?? "8667");
const MODEL_PORT = Number(process.env.M5_MODEL_PORT ?? "47828");
const MCP_A = Number(process.env.M5_MCP_A_PORT ?? "47831");
const MCP_B = Number(process.env.M5_MCP_B_PORT ?? "47832");
const KEY = `m5-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const SECRET = `sk-m5-session-${Math.random().toString(36).slice(2)}`;
const MCP_TOKEN = `mcp-${Math.random().toString(36).slice(2)}`;
const HOME = mkdtempSync(join(tmpdir(), "openbot-hermes-m5-sessions-"));

for (const port of [PORT, MODEL_PORT, MCP_A, MCP_B])
  if ([8652, 8666, 3906, 47823].includes(port))
    throw new Error(`refusing demo port ${port}`);

function sh(command: string, args: string[]): string {
  return execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function cleanup(): void {
  if (process.env.M5_KEEP === "1") {
    console.error(`keeping ${CONTAINER} and ${HOME}`);
    return;
  }
  try {
    sh("docker", ["rm", "-f", CONTAINER]);
  } catch {
    // Never started.
  }
  rmSync(HOME, { recursive: true, force: true });
}

function textChunk(model: string, text: string): string {
  return `data: ${JSON.stringify({
    id: `chatcmpl-${crypto.randomUUID()}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        delta: { role: "assistant", content: text },
        finish_reason: null,
      },
    ],
  })}\n\n`;
}

function finishChunk(model: string): string {
  return `data: ${JSON.stringify({
    id: `chatcmpl-${crypto.randomUUID()}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
  })}\n\n`;
}

const model = Bun.serve({
  hostname: "0.0.0.0",
  port: MODEL_PORT,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/v1/models")
      return Response.json({
        object: "list",
        data: [{ id: "company-model", object: "model" }],
      });
    if (url.pathname !== "/v1/chat/completions")
      return new Response("not found", { status: 404 });
    const body = (await request.json().catch(() => ({}))) as {
      model?: string;
      stream?: boolean;
    };
    const name = body.model ?? "company-model";
    const text = "Resposta do modelo falso.";
    if (body.stream === false)
      return Response.json({
        id: `chatcmpl-${crypto.randomUUID()}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: name,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: text },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    return new Response(
      `${textChunk(name, text)}${finishChunk(name)}data: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});

const mcpStub = (port: number) =>
  Bun.serve({
    hostname: "0.0.0.0",
    port,
    async fetch(request) {
      if (request.method !== "POST")
        return new Response("not found", { status: 404 });
      const body = (await request.json().catch(() => null)) as {
        id?: string | number;
        method?: string;
      } | null;
      if (!body) return new Response("bad request", { status: 400 });
      const result =
        body.method === "initialize"
          ? {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "m5-stub", version: "1.0.0" },
            }
          : body.method === "tools/list"
            ? { tools: [] }
            : body.method === "ping"
              ? {}
              : { content: [], isError: false };
      return Response.json({ jsonrpc: "2.0", id: body.id ?? null, result });
    },
  });
const mcpA = mcpStub(MCP_A);
const mcpB = mcpStub(MCP_B);

process.on("SIGINT", () => {
  cleanup();
  model.stop(true);
  mcpA.stop(true);
  mcpB.stop(true);
  process.exit(130);
});

try {
  writeFileSync(
    join(HOME, "config.yaml"),
    stringify({
      model: {
        default: "company-model",
        provider: "custom",
        base_url: `http://host.docker.internal:${MODEL_PORT}/v1`,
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
      baseUrl: `http://host.docker.internal:${MODEL_PORT}/v1`,
    },
    mcpToken: MCP_TOKEN,
    disabledToolsets: ["terminal", "browser", "computer_use"],
    bridgeHost: "host.docker.internal",
    resolveApiKey: async () => SECRET,
  });
  await provisioner.sync([
    {
      id: "m5-a",
      name: "M5 A",
      roleDescription: "Profile A",
      endpoint: `http://127.0.0.1:${MCP_A}/ag-ui`,
    },
    {
      id: "m5-b",
      name: "M5 B",
      roleDescription: "Profile B",
      endpoint: `http://127.0.0.1:${MCP_B}/ag-ui`,
    },
  ]);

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

  let ready = false;
  for (let attempt = 0; attempt < 90; attempt += 1) {
    try {
      const listed = sh("docker", [
        "exec",
        CONTAINER,
        "hermes",
        "profile",
        "list",
      ]);
      if (listed.includes("bot-m5-a") && listed.includes("bot-m5-b")) {
        ready = true;
        break;
      }
    } catch {
      // booting
    }
    await Bun.sleep(1_000);
  }
  if (!ready) throw new Error("the gateway did not list both profiles");

  // The profile list is ready before the API server is: wait for its health answer.
  let healthy = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (response.ok) {
        healthy = true;
        break;
      }
    } catch {
      // still booting
    }
    await Bun.sleep(1_000);
  }
  if (!healthy) throw new Error("the API server did not answer /health");

  const profileKey = (profile: string): string => {
    const env = readFileSync(join(HOME, "profiles", profile, ".env"), "utf8");
    return /^API_SERVER_KEY=(.+)$/m.exec(env)?.[1]?.trim() ?? KEY;
  };

  const api = async (profile: string, path: string, init: RequestInit = {}) => {
    const response = await fetch(`http://localhost:${PORT}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${profileKey(profile)}`,
        "content-type": "application/json",
        ...init.headers,
      },
    });
    return response;
  };

  const run = async (profile: string, sessionId: string, input: string) => {
    const created = await api(profile, `/p/${profile}/v1/runs`, {
      method: "POST",
      body: JSON.stringify({ input, session_id: sessionId }),
    });
    if (!created.ok)
      throw new Error(
        `${profile} run was refused: ${created.status} ${await created.text()}`,
      );
    const body = (await created.json()) as { run_id?: string };
    if (!body.run_id) throw new Error(`${profile} returned no run id`);
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const status = await api(profile, `/p/${profile}/v1/runs/${body.run_id}`);
      const payload = (await status.json()) as { status?: string };
      if (payload.status === "completed") return;
      if (payload.status === "failed" || payload.status === "unknown")
        throw new Error(`${profile} run ended ${payload.status}`);
      await Bun.sleep(500);
    }
    throw new Error(`${profile} run did not finish`);
  };

  try {
    await run("bot-m5-a", "m5-session-a", "Hello from A");
    await run("bot-m5-b", "m5-session-b", "Hello from B");
  } catch (error) {
    console.error(
      `CONTAINER LOGS:\n${sh("docker", ["logs", "--tail", "80", CONTAINER])}`,
    );
    throw error;
  }

  const sessions = (profile: string): string[] => {
    const script = `import sqlite3,json; c=sqlite3.connect("/opt/data/profiles/${profile}/state.db"); print(json.dumps([r[0] for r in c.execute("select id from sessions")]))`;
    const output = sh("docker", [
      "exec",
      CONTAINER,
      "/opt/hermes/.venv/bin/python",
      "-c",
      script,
    ]);
    return JSON.parse(output) as string[];
  };
  const a = sessions("bot-m5-a");
  const b = sessions("bot-m5-b");
  if (!a.includes("m5-session-a")) throw new Error(`A lacks its session: ${a}`);
  if (a.includes("m5-session-b"))
    throw new Error(`A can read B's session: ${a}`);
  if (!b.includes("m5-session-b")) throw new Error(`B lacks its session: ${b}`);
  if (b.includes("m5-session-a"))
    throw new Error(`B can read A's session: ${b}`);

  const logs = sh("docker", ["logs", CONTAINER]);
  if (logs.includes(SECRET))
    throw new Error("the company key appeared in logs");

  console.log(
    JSON.stringify({
      status: "passed",
      profiles: ["bot-m5-a", "bot-m5-b"],
      sessions: { a, b },
      model: "fake company-model",
      panel: sh("docker", ["port", CONTAINER, "8642/tcp"]),
    }),
  );
} finally {
  cleanup();
  model.stop(true);
  mcpA.stop(true);
  mcpB.stop(true);
}
