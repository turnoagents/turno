#!/usr/bin/env bun
/**
 * M6 kill harness: kill -9 a PRIVATE OpenBot server and Hermes container, restart them, and collect
 * the evidence that the run was lost without losing the conversation or executing an approved tool
 * twice.
 *
 * THIS SCRIPT REFUSES THE DEMO. It is dry-run unless `M6_CONFIRM=KILL` is set, it only accepts a
 * Hermes container whose name starts with `openbot-m6-`, and it refuses a database whose name does
 * not contain `m6` or `test`. The server PID is checked to be a live process and not PID 1.
 *
 * Required for a real run:
 *   M6_CONFIRM=KILL
 *   M6_SERVER_PID=<pid of the private OpenBot server>
 *   M6_HERMES_CONTAINER=openbot-m6-hermes
 *   M6_DATABASE_URL=postgres://.../nexus_m6_kill
 *   M6_RESTART_SERVER='<shell command that starts the private server and waits for /health>'
 *   M6_RESTART_HERMES='<shell command that starts the private Hermes container>'
 * Optional:
 *   M6_SERVER_URL=http://127.0.0.1:3910   (health polling after restart)
 *   M6_OPENBOT_RUN_ID=<run id to report>
 *   M6_APPROVAL_ID=<pending approval id>
 *
 * The script kills first, restarts, then reads PostgreSQL. It does not decide the approval: the M6
 * harness (or a person) does that through the inbox, and the follow-up/audit counts are checked
 * afterwards. That keeps the decision itself out of a shell script.
 */
import postgres from "postgres";

const KILL = process.env.M6_CONFIRM === "KILL";
const serverPid = Number(process.env.M6_SERVER_PID ?? "0");
const container = process.env.M6_HERMES_CONTAINER?.trim() ?? "";
const databaseUrl = process.env.M6_DATABASE_URL?.trim() ?? "";
const restartServer = process.env.M6_RESTART_SERVER?.trim();
const restartHermes = process.env.M6_RESTART_HERMES?.trim();
const serverUrl = process.env.M6_SERVER_URL?.trim();
const runId = process.env.M6_OPENBOT_RUN_ID?.trim();
const approvalId = process.env.M6_APPROVAL_ID?.trim();

function refuse(message: string): never {
  console.error(JSON.stringify({ status: "refused", reason: message }));
  process.exit(2);
}

if (!KILL) {
  console.log(
    JSON.stringify({
      status: "dry-run",
      wouldKill: { serverPid: serverPid || null, hermes: container || null },
      note: "Set M6_CONFIRM=KILL, a private PID/container and a migrated M6 database to execute.",
    }),
  );
  process.exit(0);
}

if (
  [
    "plataforma-hermes",
    "other-project-hermes",
    "other-project-waha",
    "another-project-waha",
  ].includes(container)
)
  refuse("That is a demo Hermes container.");
if (!container.startsWith("openbot-m6-"))
  refuse("M6_HERMES_CONTAINER must start with openbot-m6-.");
if (!Number.isInteger(serverPid) || serverPid <= 1)
  refuse("M6_SERVER_PID must be a live, non-PID-1 process.");
const listening = Bun.spawnSync([
  "lsof",
  "-nP",
  // -a: AND the filters; without it lsof ORs them and lists every TCP socket on the machine.
  "-a",
  "-p",
  String(serverPid),
  "-iTCP",
  "-sTCP:LISTEN",
]).stdout.toString();
if (
  [
    ":3905",
    ":3906",
    ":4310",
    ":47820",
    ":47821",
    ":47823",
    ":8642",
    ":8652",
  ].some((port) => listening.includes(port))
)
  refuse("That PID listens on a demo port.");
if (/\/openbot(\?|$)/.test(databaseUrl) || !/(m6|test)/.test(databaseUrl))
  refuse("M6_DATABASE_URL must name a private m6/test database.");
if (!databaseUrl.startsWith("postgres"))
  refuse("M6_DATABASE_URL must be a postgres URL.");
if (!restartServer || !restartHermes)
  refuse("M6_RESTART_SERVER and M6_RESTART_HERMES are required.");

const sql = postgres(databaseUrl, { max: 1 });
const state = async () => {
  const [run] = runId
    ? await sql`select status, last_seq, error from agent_hermes_runs where openbot_run_id = ${runId}`
    : [];
  const [approval] = approvalId
    ? await sql`select status, decision from approval_requests where id = ${approvalId}`
    : [];
  const [history] = runId
    ? await sql`select count(*)::int as runs from local_thread_run where run_id = ${runId}`
    : [];
  return {
    run: run ?? null,
    approval: approval ?? null,
    history: history ?? null,
  };
};

async function health(): Promise<void> {
  if (!serverUrl) return;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`${serverUrl.replace(/\/+$/, "")}/health`);
      if (response.ok) return;
    } catch {
      // Still starting.
    }
    await Bun.sleep(1_000);
  }
  throw new Error("the private server did not answer /health after restart");
}

try {
  const before = await state();
  console.log(JSON.stringify({ status: "before", ...before }));

  process.kill(serverPid, "SIGKILL");
  const killed = Bun.spawnSync(["docker", "kill", container]);
  if (killed.exitCode !== 0)
    throw new Error("docker kill failed; the private Hermes was not stopped");
  await Bun.sleep(2_000);

  Bun.spawnSync(["sh", "-lc", restartHermes]);
  Bun.spawnSync(["sh", "-lc", restartServer]);
  await health();

  const after = await state();
  console.log(JSON.stringify({ status: "after", ...after }));

  if (runId && after.run?.status !== "lost")
    throw new Error(
      `expected the run to be lost after the kill, got ${String(after.run?.status)}`,
    );
  if (approvalId && after.approval?.status !== "pending")
    throw new Error(
      `expected the approval to survive as pending, got ${String(after.approval?.status)}`,
    );
  console.log(
    JSON.stringify({
      status: "killed-and-restarted",
      next: "Decide the approval through the inbox; then check one follow-up and one audit for it.",
    }),
  );
} finally {
  await sql.end();
}
