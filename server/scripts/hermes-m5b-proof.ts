#!/usr/bin/env bun
/**
 * M5b proof: disconnect a ChatGPT account from an isolated Hermes gateway while a run is in progress.
 *
 * It creates its own disposable Postgres and its own Hermes container, both private to this run. The
 * gateway has `--network none` and no published ports; the model is a fake that lives inside it; the
 * credential is a fake that Hermes stores through its own writer. No account, key or live provider is
 * contacted, and the demo containers and ports are never touched.
 *
 * It is dry-run unless `M5B_CONFIRM=PROOF` is set. It applies the guards of hermes-m6-kill.ts: demo
 * container names and ports are refused, the database name must contain `m6` or `test`, and the
 * container name must be the private one this script creates. The production target guard in
 * hermes-target-guard.ts still checks every gateway signal, so the container name follows its
 * `openbot-hermes-<installation>` rule; the M6 prefix is kept as the `m6` installation name.
 *
 * Sequence, through the production adapters and `createHermesDisconnect`:
 *   seed a fake credential -> a Bot run answers with it -> a second run is held by the fake model
 *   -> disconnect: close admission, cancel the held run, stop the gateway (the held run dies),
 *   remove the credential with hermes-pool-clear.py, start a new gateway generation, verify a new
 *   run is refused without a model call, reopen admission, write the audit row.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { createHermesAccountLifecycle } from "../src/agents/hermes-account-lifecycle";
import { createHermesAdmission } from "../src/agents/hermes-admission";
import { createHermesDisconnectAudit } from "../src/agents/hermes-disconnect-audit";
import {
  createHermesDockerGateway,
  type DockerGatewayApi,
} from "../src/agents/hermes-docker-gateway";
import { createHermesPoolClearer } from "../src/agents/hermes-pool-clear";
import { createAgentHermesRunStore } from "../src/agents/hermes-runs";
import { createAuditStore } from "../src/audit";
import { addressOf, createDatabase } from "../src/db/client";

type Identity = { pid: number; generation: string };
type AuditRow = {
  event_type: string;
  target_type: string;
  target_id: string;
  actor_user_id: string | null;
  payload: {
    action?: string;
    outcome?: string;
    recovered?: boolean;
    recoveryOwner?: string;
  } | null;
};
type LogEntry = { phase: string; slow: boolean; fake_credential: boolean };

const CONFIRM = process.env.M5B_CONFIRM === "PROOF";
const INSTALLATION = "m6-nexus";
const CONTAINER = `openbot-hermes-${INSTALLATION}`;
const PG_CONTAINER = "openbot-m6-pg-nexus";
const PG_PORT = 55444;
const PG_DB = "m6_m5b_proof";
const FAKE_PORT = 8099;
const IMAGE = "other-project-hermes:088f657";
const BOT = "m6-bot";
const SLOW_RUN = "m6-slow-run";
const PROVIDER = "openai-codex";
const PYTHON = "/opt/hermes/.venv/bin/python3";
const HERMES_SOURCE = "/opt/hermes";

const serverDir = join(import.meta.dir, "..");
const fixtures = join(serverDir, "tests", "fixtures");
const scripts = join(serverDir, "scripts");

const DEMO_CONTAINERS = [
  "plataforma-hermes",
  "other-project-hermes",
  "other-project-waha",
  "another-project-waha",
];
const DEMO_PORTS = [3905, 3906, 4310, 47820, 47821, 47823, 8642, 8652];

function refuse(reason: string): never {
  console.error(JSON.stringify({ status: "refused", reason }));
  process.exit(2);
}

if (!CONFIRM) {
  console.log(
    JSON.stringify({
      status: "dry-run",
      wouldCreate: {
        postgres: PG_CONTAINER,
        gateway: CONTAINER,
        image: IMAGE,
        network: "none",
      },
      note: "Set M5B_CONFIRM=PROOF to run. Nothing is started in dry-run.",
    }),
  );
  process.exit(0);
}

if (
  DEMO_CONTAINERS.includes(CONTAINER) ||
  DEMO_CONTAINERS.includes(PG_CONTAINER)
)
  refuse("That is a demo container name.");
if (!CONTAINER.startsWith("openbot-hermes-m6-"))
  refuse("The gateway name must be the private m6 one.");
if (!/(m6|test)/.test(PG_DB))
  refuse("The proof database must name m6 or test.");
if (DEMO_PORTS.includes(PG_PORT) || DEMO_PORTS.includes(FAKE_PORT))
  refuse("A proof port is a demo port.");

async function docker(
  args: string[],
): Promise<{ code: number; out: string; err: string }> {
  const proc = Bun.spawn(["docker", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code: await proc.exited, out, err };
}

async function waitFor(
  check: () => Promise<boolean>,
  timeoutMs: number,
  what: string,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await Bun.sleep(500);
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

const pgPassword = randomBytes(18).toString("hex");
const databaseUrl = `postgres://postgres:${pgPassword}@127.0.0.1:${PG_PORT}/${PG_DB}`;
const evidence: Record<string, unknown> = {};

if ((await docker(["inspect", CONTAINER])).code === 0)
  refuse("A container with the private gateway name already exists.");

const home = await mkdtemp(join(tmpdir(), "openbot-m6-nexus-home-"));

async function readLog(): Promise<LogEntry[]> {
  try {
    const text = await readFile(join(home, "fake-model.log"), "utf8");
    return text.trim()
      ? text
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as LogEntry)
      : [];
  } catch {
    return [];
  }
}

function botEnv(): string[] {
  return [
    "-e",
    "HERMES_HOME=/opt/data",
    "-e",
    "HOME=/opt/data/home",
    "-e",
    `HERMES_CODEX_BASE_URL=http://127.0.0.1:${FAKE_PORT}`,
  ];
}

function botArgs(action: string, prompt?: string): string[] {
  return [
    PYTHON,
    "-I",
    "/fixture/hermes-m5b-bot.py",
    HERMES_SOURCE,
    action,
    ...(prompt ? [prompt] : []),
  ];
}

async function bot(
  action: string,
  prompt?: string,
): Promise<{ code: number; status: string }> {
  const result = await docker([
    "exec",
    ...botEnv(),
    CONTAINER,
    ...botArgs(action, prompt),
  ]);
  let status = "unparsed";
  try {
    const parsed = JSON.parse(result.out.trim().split("\n").at(-1) ?? "{}") as {
      status?: unknown;
    };
    status = String(parsed.status ?? "unparsed");
  } catch {
    status = "unparsed";
  }
  return { code: result.code, status };
}

let gatewayStarted = false;
let heldRun: Bun.Subprocess | undefined;
let admissionHandle: ReturnType<typeof createHermesAdmission> | undefined;
let runsHandle: ReturnType<typeof createAgentHermesRunStore> | undefined;
let sqlHandle: SQL | undefined;

const pgStart = await docker([
  "run",
  "-d",
  "--name",
  PG_CONTAINER,
  "-e",
  `POSTGRES_PASSWORD=${pgPassword}`,
  "-e",
  `POSTGRES_DB=${PG_DB}`,
  "-p",
  `127.0.0.1:${PG_PORT}:5432`,
  "pgvector/pgvector:pg17",
]);

try {
  if (pgStart.code !== 0)
    throw new Error("The private Postgres could not start.");

  // Over TCP from the host: the image's initialisation server answers pg_isready on its socket
  // before the real server listens, so only a query through the published port proves it is ready.
  await waitFor(
    async () => {
      const probe = new SQL(addressOf(databaseUrl));
      try {
        await probe`select 1`;
        return true;
      } catch {
        return false;
      } finally {
        await probe.close();
      }
    },
    90_000,
    "the private Postgres",
  );

  // Migrations run with the repository's own runner, against the disposable database only.
  const migrate = Bun.spawn(["bun", join(scripts, "migrate.ts")], {
    cwd: serverDir,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdout: "pipe",
    stderr: "pipe",
  });
  await migrate.exited;
  if (migrate.exitCode !== 0) {
    const tail =
      (await new Response(migrate.stderr).text()) +
      (await new Response(migrate.stdout).text());
    throw new Error(
      `The migrations did not apply to the private database: ${tail.replaceAll(pgPassword, "***").slice(-600)}`,
    );
  }
  evidence.migrated = true;

  // The gateway: no network, no published ports, the installation's labels, and the home mounted.
  const created = await docker([
    "create",
    "--name",
    CONTAINER,
    "--network",
    "none",
    "--label",
    `org.openbot.installation=${INSTALLATION}`,
    "--label",
    "org.openbot.component=hermes-gateway",
    "-v",
    `${home}:/opt/data`,
    "-v",
    `${fixtures}:/fixture:ro`,
    "--entrypoint",
    PYTHON,
    IMAGE,
    "-I",
    "/fixture/hermes-m5b-gateway.py",
  ]);
  if (created.code !== 0)
    throw new Error("The private gateway could not be created.");
  if ((await docker(["start", CONTAINER])).code !== 0)
    throw new Error("The private gateway could not start.");
  gatewayStarted = true;
  await waitFor(
    async () => {
      try {
        return (await readFile(join(home, "gateway-ready"), "utf8")).includes(
          "ready",
        );
      } catch {
        return false;
      }
    },
    60_000,
    "the gateway to be ready",
  );

  const containerId = (
    await docker(["inspect", "--format", "{{.Id}}", CONTAINER])
  ).out.trim();
  const dockerApi: DockerGatewayApi = {
    async inspect(id) {
      const result = await docker(["inspect", id]);
      if (result.code !== 0) throw new Error("Gateway inspect failed.");
      return JSON.parse(result.out)[0];
    },
    async signal(id, signal) {
      if ((await docker(["kill", "--signal", signal, id])).code !== 0)
        throw new Error("Gateway signal failed.");
    },
    async start(id) {
      if ((await docker(["start", id])).code !== 0)
        throw new Error("Gateway start failed.");
    },
    sleep: (ms) => Bun.sleep(ms),
  };
  const gateway = createHermesDockerGateway({
    installation: INSTALLATION,
    containerId,
    docker: dockerApi,
    stopTimeoutMs: 10_000,
  });

  // The fake credential, then one run that the fake model answers with it.
  if ((await bot("seed")).status !== "seeded")
    throw new Error("The fake credential was not stored.");
  const first = await bot("run", "Say hello");
  evidence.beforeDisconnect = {
    answered: first.status === "answered",
    code: first.code,
  };
  if (first.status !== "answered")
    throw new Error("The Bot did not answer with the connected credential.");

  // Real admission, real run store and the real audit trail, all in the disposable database.
  const adm = createHermesAdmission(databaseUrl, INSTALLATION);
  const rn = createAgentHermesRunStore(databaseUrl);
  admissionHandle = adm;
  runsHandle = rn;
  await rn.ready();
  const q = new SQL(addressOf(databaseUrl));
  sqlHandle = q;
  const audit = createAuditStore(createDatabase(databaseUrl, { max: 2 }));
  await rn.upsert({
    openbotRunId: SLOW_RUN,
    threadId: "m6-thread",
    botId: BOT,
    actorId: "m6-person",
    status: "running",
  });

  // A run the fake model holds: it is in progress when the disconnect starts.
  const held = Bun.spawn(
    ["docker", "exec", ...botEnv(), CONTAINER, ...botArgs("run", "slow-run")],
    {
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  heldRun = held;
  await waitFor(
    async () =>
      (await readLog()).some(
        (entry) => entry.slow && entry.phase === "arrived",
      ),
    30_000,
    "the held run to reach the model",
  );

  let owner = "";
  let oldIdentity: Identity | undefined;
  let recoveryOld: Identity | undefined;
  let logBeforeDisconnect = 0;
  let phase: "disconnect" | "recovery" = "disconnect";
  const realPool = createHermesPoolClearer({
    home,
    provider: PROVIDER,
    run: async (provider) => {
      const result = await docker([
        "run",
        "--rm",
        "--network",
        "none",
        "-v",
        `${home}:/opt/data`,
        "-v",
        `${scripts}:/scripts:ro`,
        "-e",
        "HERMES_HOME=/opt/data",
        "-e",
        "HOME=/opt/data/home",
        "--entrypoint",
        PYTHON,
        IMAGE,
        "-I",
        "/scripts/hermes-pool-clear.py",
        HERMES_SOURCE,
        provider,
      ]);
      if (result.code !== 0) throw new Error("Credential removal failed.");
      return result.out;
    },
  });
  const pool = {
    async clear() {
      const cleared = await realPool.clear();
      evidence.poolCleared = cleared;
      return cleared;
    },
    async verify() {
      await realPool.verify();
    },
  };
  const gatewayPort = {
    identity: () => gateway.identity(),
    current: () => gateway.current(),
    async stop(identity: Identity) {
      await gateway.stop(identity);
      // 0 means the gateway exited on SIGTERM; 137 would mean the SIGKILL fallback was needed.
      const exitCode = Number(
        (
          await docker([
            "inspect",
            "--format",
            "{{.State.ExitCode}}",
            CONTAINER,
          ])
        ).out.trim(),
      );
      const heldExit = await Promise.race([
        held.exited,
        Bun.sleep(15_000).then(() => "still-running"),
      ]);
      if (phase === "disconnect") {
        evidence.gatewayExitCode = exitCode;
        evidence.heldRunExitCode = heldExit;
      } else {
        evidence.recoveryGatewayExitCode = exitCode;
      }
    },
    start: (identity: Identity) => gateway.start(identity),
    startStopped: () => gateway.startStopped(),
  };
  const admissionPort = {
    withExclusive: <T>(work: () => Promise<T>) => adm.withExclusive(work),
    withAdmission: <T>(work: () => Promise<T>) => adm.withAdmission(work),
    recoverDisconnecting: (finish: (value: string) => Promise<void>) =>
      adm.recoverDisconnecting(finish),
    openAdmission: (candidate: string) => adm.openAdmission(candidate),
    async closeAdmission() {
      owner = await adm.closeAdmission();
      evidence.refusedWhileClosed = await adm
        .withAdmission(async () => "admitted")
        .then(
          () => false,
          () => true,
        );
      oldIdentity = await gateway.identity();
      logBeforeDisconnect = (await readLog()).length;
      return owner;
    },
    close: () => adm.close(),
  };
  const auditRows = createHermesDisconnectAudit({
    store: audit,
    installation: INSTALLATION,
    provider: PROVIDER,
  });
  const runsPort = {
    ...rn,
    async cancelForDisconnect(botIds: readonly string[]) {
      const count = await rn.cancelForDisconnect(botIds);
      if (phase === "disconnect") evidence.cancelledRuns = count;
      else evidence.recoveryCancelledRuns = count;
      return count;
    },
  };
  const lifecycle = createHermesAccountLifecycle({
    installation: INSTALLATION,
    provider: PROVIDER,
    botIds: [BOT],
    admission: admissionPort,
    runs: runsPort,
    gateway: gatewayPort,
    pool,
    audit: auditRows,
    hasRecoveryAudit: async (recoveryOwner) => {
      const rows = await q<{ found: number }[]>`
        SELECT 1 AS found FROM audit_events
        WHERE event_type = 'credential.revoked'
          AND target_type = 'model_account'
          AND target_id = ${`${INSTALLATION}:${PROVIDER}`}
          AND payload->>'recoveryOwner' = ${recoveryOwner}
        LIMIT 1`;
      return rows.length > 0;
    },
    async verifyNoCredential() {
      const refused = await bot("run", "Say hello");
      if (phase === "disconnect") {
        evidence.newRunAfterDisconnect = {
          status: refused.status,
          code: refused.code,
        };
        const logAfter = (await readLog()).length;
        evidence.modelCallsDuringDisconnect = logAfter - logBeforeDisconnect;
        if (logAfter !== logBeforeDisconnect)
          throw new Error("The model was called after the disconnect.");
        const next = await gateway.current();
        if (oldIdentity && next.identity)
          evidence.generations = {
            old: oldIdentity.pid,
            new: next.identity.pid,
            oldGeneration: oldIdentity.generation,
            newGeneration: next.identity.generation,
          };
      } else {
        evidence.newRunAfterRecovery = {
          status: refused.status,
          code: refused.code,
        };
        const next = await gateway.current();
        if (recoveryOld && next.identity)
          evidence.recoveryGenerations = {
            old: recoveryOld.pid,
            new: next.identity.pid,
            oldGeneration: recoveryOld.generation,
            newGeneration: next.identity.generation,
          };
      }
      if (refused.code !== 3 || refused.status !== "refused")
        throw new Error("A new run still resolved the disconnected account.");
    },
  });

  phase = "disconnect";
  await lifecycle.disconnect("m6-admin");
  evidence.disconnect = "disconnected";

  // What a reader of the trail and the run table sees after the normal disconnect.
  evidence.heldRunStatus = (await rn.get(SLOW_RUN))?.status ?? null;
  evidence.admissionState = (await adm.state()).state;
  const onDisk = await readFile(join(home, "auth.json"), "utf8").catch(
    () => "{}",
  );
  evidence.credentialOnDisk = onDisk.includes(PROVIDER) ? "present" : "absent";

  /*
   * Boot recovery: seed the credential again and close the fence as a crash between the fence and
   * the pool cleanup would. The recovery must finish forward: cancel, stop the old process, remove
   * the credential, start a new process, verify, audit and only then reopen admission.
   */
  phase = "recovery";
  const seededAgain = await bot("seed");
  if (seededAgain.status !== "seeded")
    throw new Error("The fake credential was not stored again.");
  const RECOVERY_RUN = "m6-recovery-run";
  await rn.upsert({
    openbotRunId: RECOVERY_RUN,
    threadId: "m6-recovery-thread",
    botId: BOT,
    actorId: "m6-person",
    status: "running",
  });
  recoveryOld = await gateway.identity();
  const logBeforeRecovery = (await readLog()).length;
  const crashOwner = await adm.closeAdmission();
  evidence.interruptedFence = { closed: true, owner: crashOwner.length > 0 };
  evidence.recovered = await lifecycle.recover();
  evidence.recoveryAdmissionState = (await adm.state()).state;
  evidence.recoveryRunStatus = (await rn.get(RECOVERY_RUN))?.status ?? null;
  evidence.modelCallsDuringRecovery =
    (await readLog()).length - logBeforeRecovery;
  const recoveryOnDisk = await readFile(join(home, "auth.json"), "utf8").catch(
    () => "{}",
  );
  evidence.recoveryCredentialOnDisk = recoveryOnDisk.includes(PROVIDER)
    ? "present"
    : "absent";

  // Both audit rows: the admin's disconnect and the boot's recovered one.
  const rows = await q<
    AuditRow[]
  >`SELECT event_type, target_type, target_id, actor_user_id, payload
    FROM audit_events WHERE target_type = 'model_account' ORDER BY created_at`;
  evidence.auditRows = rows.map((row) => ({
    eventType: row.event_type,
    targetType: row.target_type,
    targetId: row.target_id,
    actor: row.actor_user_id,
    action: row.payload?.action,
    outcome: row.payload?.outcome,
    recovered: row.payload?.recovered === true,
    recoveryOwner: row.payload?.recoveryOwner ? "present" : null,
  }));

  console.log(JSON.stringify({ status: "proved", ...evidence }, null, 2));
} catch (error) {
  console.error(
    JSON.stringify({
      status: "failed",
      reason: error instanceof Error ? error.message : "unknown",
      evidence,
    }),
  );
  process.exitCode = 1;
} finally {
  heldRun?.kill();
  await admissionHandle?.close().catch(() => undefined);
  await runsHandle?.close().catch(() => undefined);
  await sqlHandle?.close().catch(() => undefined);
  if (gatewayStarted) await docker(["rm", "-f", CONTAINER]);
  await docker(["rm", "-f", PG_CONTAINER]);
  await rm(home, { recursive: true, force: true });
}
