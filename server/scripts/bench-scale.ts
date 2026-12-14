/**
 * Scale benchmark harness (#767).
 *
 * Provisions an isolated disposable PostgreSQL database derived from DATABASE_URL (or
 * TEST_DATABASE_URL), runs the full migration journal on it, boots createApp(), seeds N agents
 * (default 190) with conversations, memberships, and thread mappings, and drives 1 minute of
 * mixed traffic (openConversation, sendMessage, turnCycle with a fake model endpoint, markRead,
 * listConversations, listAgents).
 *
 * The user's configured database is never touched: a dedicated `openbot_bench_scale_<id>` database
 * is created before the run and dropped with `DROP DATABASE ... WITH (FORCE)` on teardown.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import postgres from "postgres";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentFetch } from "../src/agents/endpoint";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { createRuntimeAgentLoader } from "../src/agents/runtime-agents";
import { createApp } from "../src/app";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime } from "../src/copilot";
import { applyMigrations } from "../src/db/apply-migrations";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channelAgents,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  users,
} from "../src/db/schema";

type OperationName =
  | "openConversation"
  | "sendMessage"
  | "turnCycle"
  | "markRead"
  | "listConversations"
  | "listAgents";

type OperationStats = {
  count: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
};

export type ScaleBenchReport = {
  type: "bench-scale-complete";
  timestamp: string;
  agents: number;
  durationMs: number;
  bootMs: number;
  cpu: {
    userMs: number;
    systemMs: number;
    totalMs: number;
    percentOfOneCore: number;
  };
  eventLoopLagMs: {
    p50: number;
    p95: number;
    max: number;
  };
  operations: Record<OperationName, OperationStats>;
  failed: Record<OperationName, number>;
};

function parseArgInt(flag: string, envVar: string, fallback: number): number {
  const prefix = `--${flag}=`;
  const arg = process.argv.find((entry) => entry.startsWith(prefix));
  const raw = arg ? arg.slice(prefix.length) : process.env[envVar];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid value for --${flag} / ${envVar}: ${raw}`);
  }
  return parsed;
}

function parseOutPath(): string {
  const prefix = "--out=";
  const arg = process.argv.find((entry) => entry.startsWith(prefix));
  return resolve(
    process.cwd(),
    arg
      ? arg.slice(prefix.length)
      : process.env.BENCH_OUT || ".openbot-build/bench-scale/report.json",
  );
}

function percentile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((q / 100) * sorted.length) - 1),
  );
  return Number((sorted[index] ?? 0).toFixed(2));
}

function summarizeSamples(samples: number[]): OperationStats {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs:
      sorted.length > 0
        ? Number((sorted[sorted.length - 1] ?? 0).toFixed(2))
        : 0,
  };
}

function buildDisposableUrls(baseDatabaseUrl: string): {
  adminUrl: string;
  disposableUrl: string;
  disposableDbName: string;
} {
  const parsed = new URL(baseDatabaseUrl);
  if (!/^postgres(?:ql)?:$/.test(parsed.protocol)) {
    throw new Error(
      "DATABASE_URL must use the postgres:// or postgresql:// protocol.",
    );
  }
  const disposableDbName = `openbot_bench_scale_${randomBytes(4).toString("hex")}`;
  const admin = new URL(parsed.toString());
  admin.pathname = "/postgres";

  const disposable = new URL(parsed.toString());
  disposable.pathname = `/${disposableDbName}`;

  return {
    adminUrl: admin.toString(),
    disposableUrl: disposable.toString(),
    disposableDbName,
  };
}

/**
 * Starts a local fake OpenAI Responses/Chat endpoint so turnCycle exercises the full server
 * runtime and persistence pipeline without external network calls.
 */
function startFakeModelServer() {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.endsWith("/models")) {
        return Response.json({
          data: [{ id: "gpt-5.5", object: "model" }],
        });
      }
      const sse = [
        `data: ${JSON.stringify({
          id: "chatcmpl-bench",
          object: "chat.completion.chunk",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "Ack." },
              finish_reason: null,
            },
          ],
        })}\n\n`,
        `data: ${JSON.stringify({
          id: "chatcmpl-bench",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 32, completion_tokens: 4, total_tokens: 36 },
        })}\n\n`,
        "data: [DONE]\n\n",
      ].join("");
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  return {
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    stop: () => server.stop(true),
  };
}

function formatTable(report: ScaleBenchReport): string {
  const header = [
    "| Operation         | Count | p50 (ms) | p95 (ms) | max (ms) |",
    "| ----------------- | ----: | -------: | -------: | -------: |",
  ];
  const rows = (
    Object.entries(report.operations) as [OperationName, OperationStats][]
  ).map(
    ([name, stats]) =>
      `| ${name.padEnd(17)} | ${String(stats.count).padStart(5)} | ${stats.p50Ms
        .toFixed(2)
        .padStart(8)} | ${stats.p95Ms.toFixed(2).padStart(8)} | ${stats.maxMs
        .toFixed(2)
        .padStart(8)} |`,
  );
  const summary = [
    "",
    `Agents seeded      : ${report.agents}`,
    `Boot time          : ${report.bootMs.toFixed(2)} ms`,
    `Duration           : ${report.durationMs} ms`,
    `CPU (1 core %)     : ${report.cpu.percentOfOneCore.toFixed(2)}% (user ${report.cpu.userMs.toFixed(1)} ms, sys ${report.cpu.systemMs.toFixed(1)} ms)`,
    `Event loop lag (ms): p50=${report.eventLoopLagMs.p50.toFixed(2)} p95=${report.eventLoopLagMs.p95.toFixed(2)} max=${report.eventLoopLagMs.max.toFixed(2)}`,
    `Failed requests    : ${JSON.stringify(report.failed)}`,
  ];
  return [...header, ...rows, ...summary].join("\n");
}

async function runBench(): Promise<void> {
  const rawDatabaseUrl =
    process.env.DATABASE_URL?.trim() || process.env.TEST_DATABASE_URL?.trim();
  if (!rawDatabaseUrl) {
    throw new Error(
      "DATABASE_URL (or TEST_DATABASE_URL) must be set to create the disposable scale benchmark database.",
    );
  }

  const agentCount = parseArgInt("agents", "BENCH_AGENTS", 190);
  const durationMs = parseArgInt("duration-ms", "BENCH_DURATION_MS", 60_000);
  const outPath = parseOutPath();

  const { adminUrl, disposableUrl, disposableDbName } =
    buildDisposableUrls(rawDatabaseUrl);
  const adminSql = postgres(adminUrl, { max: 1, onnotice: () => {} });
  const fakeModel = startFakeModelServer();

  await adminSql.unsafe(`CREATE DATABASE "${disposableDbName}"`);

  let database: ReturnType<typeof createDatabase> | undefined;
  try {
    const migrationSql = postgres(disposableUrl, {
      max: 1,
      onnotice: () => {},
    });
    try {
      await applyMigrations(
        migrationSql,
        join(import.meta.dir, "..", "drizzle"),
      );
    } finally {
      await migrationSql.end({ timeout: 5 });
    }

    const bootStart = performance.now();
    process.env.OPENAI_BASE_URL = fakeModel.baseUrl;
    process.env.OPENAI_API_KEY = "bench-scale-fake-key";
    // The install gate has one exception, and it is the development script on a loopback caller.
    process.env.OPENBOT_DEV = "true";
    const config = loadConfig({
      DATABASE_URL: disposableUrl,
      KEY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      OPENBOT_SINGLE_USER: "true",
      OPENBOT_DEV: "true",
      OPENBOT_PERSISTENCE: "postgres",
      OPENBOT_EDITION: "team",
      OPENAI_API_KEY: "bench-scale-fake-key",
      OPENAI_BASE_URL: fakeModel.baseUrl,
    });

    database = createDatabase(disposableUrl, { max: 10 });
    const actorId = "dev-local-user";
    const agentProfileStore = createAgentProfileStore(database, undefined);
    const threadIdentity = createThreadIdentity("bench-scale");
    const channelStore = createChannelStore(
      database,
      agentProfileStore,
      threadIdentity,
    );
    const runtime = mountCopilotRuntime(
      config,
      createActorAgentResolver({
        model: { provider: "openai", defaultModel: "gpt-5.5" },
        loadAgents: createRuntimeAgentLoader(database),
        resolveModelApiKey: async () => "bench-scale-fake-key",
        agentFetch: createAgentFetch({ allowPrivateHosts: true }),
      }),
      async () => ({ id: actorId, name: "Scale Bench User" }),
      async () => ({ id: actorId, role: "admin" }),
    );
    // createApp takes its optional stores positionally; build the argument list once rather than
    // spelling a dozen undefineds.
    const appArgs = new Array(createApp.length).fill(undefined) as Parameters<
      typeof createApp
    >;
    appArgs[0] = config;
    appArgs[6] = runtime.handler;
    appArgs[9] = agentProfileStore;
    appArgs[10] = channelStore;
    appArgs[16] = threadIdentity;
    const app = createApp(...appArgs);
    const bootMs = Number((performance.now() - bootStart).toFixed(2));

    await database
      .insert(users)
      .values({
        id: actorId,
        email: "bench@example.test",
        name: "Scale Bench User",
      })
      .onConflictDoNothing();

    const seededAgentIds: string[] = [];
    const seededChannels: {
      channelId: string;
      threadId: string;
      agentId: string;
    }[] = [];

    for (let i = 0; i < agentCount; i += 1) {
      const agentId = `bench-agent-${String(i + 1).padStart(3, "0")}`;
      const channelId = `bench-channel-${String(i + 1).padStart(3, "0")}`;
      const threadId = `bench-thread-${String(i + 1).padStart(3, "0")}`;
      seededAgentIds.push(agentId);
      seededChannels.push({ channelId, threadId, agentId });

      await database.insert(agents).values({
        id: agentId,
        name: `Bench Agent ${i + 1}`,
        type: "built_in",
        configuration: {
          systemPrompt: `You are benchmark agent #${i + 1}. Answer concisely.`,
        },
      });
      await database.insert(agentProfiles).values({
        agentId,
        title: `Scale Coworker ${i + 1}`,
        roleDescription: "Handles benchmark traffic under 190-agent load.",
        avatarSeed: agentId,
        visibility: "public",
      });
      const timestamp = new Date(Date.now() - (agentCount - i) * 1_000);
      await database.insert(channels).values({
        id: channelId,
        name: `Bench Agent ${i + 1}`,
        description: "",
        summary: `Scale conversation ${i + 1}`,
        summaryAt: timestamp,
        lastMessage: "Initial seeded message.",
        lastMessageAt: timestamp,
        lastMessageAgentId: agentId,
      });
      await database.insert(channelMemberships).values({
        channelId,
        userId: actorId,
      });
      await database.insert(channelAgents).values({
        channelId,
        agentId,
      });
      await database.insert(intelligenceChannelMappings).values({
        userId: actorId,
        channelId,
        threadId,
      });
    }

    const samples: Record<OperationName, number[]> = {
      openConversation: [],
      sendMessage: [],
      turnCycle: [],
      markRead: [],
      listConversations: [],
      listAgents: [],
    };
    const failed: Record<OperationName, number> = {
      openConversation: 0,
      sendMessage: 0,
      turnCycle: 0,
      markRead: 0,
      listConversations: 0,
      listAgents: 0,
    };

    const recordOp = async (
      name: OperationName,
      fn: () => Promise<Response>,
    ) => {
      const t0 = performance.now();
      const response = await fn();
      samples[name].push(performance.now() - t0);
      if (!response.ok) {
        if (failed[name] === 0) {
          const detail = await response
            .clone()
            .text()
            .catch(() => "(body unavailable)");
          console.error(
            `bench-scale: ${name} failed with ${response.status}: ${detail.slice(0, 300)}`,
          );
        }
        failed[name] += 1;
      }
    };

    const loopDelay = monitorEventLoopDelay({ resolution: 10 });
    loopDelay.enable();
    const cpuStart = process.cpuUsage();
    const wallStart = performance.now();
    let step = 0;

    const runOnce = async (
      target: (typeof seededChannels)[number],
      text: string,
    ) => {
      const runId = `run-${randomUUID()}`;
      const response = await app.request(
        `http://openbot.local/api/runtime/agent/${target.agentId}/run`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "text/event-stream",
            origin: "http://openbot.local",
          },
          body: JSON.stringify({
            threadId: target.threadId,
            runId,
            state: {},
            tools: [],
            context: [],
            forwardedProps: {},
            messages: [
              { id: `msg-user-${runId}`, role: "user", content: text },
            ],
          }),
        },
      );
      // The runtime answers with the turn's event stream; reading it is what waits for the turn.
      await response.text();
      return response;
    };

    while (performance.now() - wallStart < durationMs) {
      const target = seededChannels[step % seededChannels.length];
      if (!target) break;
      const mode = step % 6;

      if (mode === 0) {
        await recordOp("openConversation", async () => {
          const response = await app.request(
            `http://openbot.local/api/runtime/threads/${target.threadId}/messages?limit=30`,
          );
          await response.clone().text();
          return response;
        });
      } else if (mode === 1) {
        await recordOp("sendMessage", () =>
          runOnce(target, `Benchmark message ${step} for ${target.agentId}`),
        );
      } else if (mode === 2) {
        await recordOp("turnCycle", async () => {
          const response = await runOnce(target, `Turn cycle check ${step}`);
          const read = await app.request(
            `http://openbot.local/api/runtime/threads/${target.threadId}/messages?limit=30`,
          );
          await read.clone().text();
          return response;
        });
      } else if (mode === 3) {
        await recordOp("markRead", async () =>
          app.request(
            `http://openbot.local/api/channels/${target.channelId}/read`,
            {
              method: "PUT",
              headers: { origin: "http://openbot.local" },
            },
          ),
        );
      } else if (mode === 4) {
        await recordOp("listConversations", async () => {
          const response = await app.request(
            "http://openbot.local/api/channels",
          );
          await response.clone().text();
          return response;
        });
      } else {
        await recordOp("listAgents", async () => {
          const response = await app.request("http://openbot.local/api/agents");
          await response.clone().text();
          return response;
        });
      }

      step += 1;
    }

    const elapsedWallMs = Math.max(1, performance.now() - wallStart);
    const cpuDelta = process.cpuUsage(cpuStart);
    loopDelay.disable();

    const userMs = Number((cpuDelta.user / 1_000).toFixed(2));
    const systemMs = Number((cpuDelta.system / 1_000).toFixed(2));
    const totalMs = Number((userMs + systemMs).toFixed(2));
    const percentOfOneCore = Number(
      ((totalMs / elapsedWallMs) * 100).toFixed(2),
    );

    const report: ScaleBenchReport = {
      type: "bench-scale-complete",
      timestamp: new Date().toISOString(),
      agents: agentCount,
      durationMs: Math.round(elapsedWallMs),
      bootMs,
      cpu: {
        userMs,
        systemMs,
        totalMs,
        percentOfOneCore,
      },
      eventLoopLagMs: {
        p50: Number((loopDelay.percentile(50) / 1e6).toFixed(2)),
        p95: Number((loopDelay.percentile(95) / 1e6).toFixed(2)),
        max: Number((loopDelay.max / 1e6).toFixed(2)),
      },
      failed,
      operations: {
        openConversation: summarizeSamples(samples.openConversation),
        sendMessage: summarizeSamples(samples.sendMessage),
        turnCycle: summarizeSamples(samples.turnCycle),
        markRead: summarizeSamples(samples.markRead),
        listConversations: summarizeSamples(samples.listConversations),
        listAgents: summarizeSamples(samples.listAgents),
      },
    };

    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

    console.log(formatTable(report));
    console.log(JSON.stringify(report));
    const totalFailed = Object.values(report.failed).reduce(
      (sum, count) => sum + count,
      0,
    );
    if (totalFailed > 0)
      throw new Error(
        `bench-scale measured ${totalFailed} failed request(s): ${JSON.stringify(report.failed)}`,
      );
  } finally {
    fakeModel.stop();
    if (database) {
      await database.$client.end({ timeout: 5 }).catch(() => undefined);
    }
    await adminSql
      .unsafe(`DROP DATABASE IF EXISTS "${disposableDbName}" WITH (FORCE)`)
      .catch(() => undefined);
    await adminSql.end({ timeout: 5 }).catch(() => undefined);
  }
}

if (import.meta.main) {
  await runBench();
}
