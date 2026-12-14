/**
 * One command for the isolated Playwright suite:
 *
 *   bun e2e/run.ts
 *
 * It never touches the preview on 3907 or the shared database on 55433. The run:
 *   1. starts a disposable `pgvector/pgvector:pg17` container and creates `openbot_test_sentinel`;
 *   2. applies the migrations and seeds one administrator per selected test file, plus
 *      `qa@turno.local` (#543);
 *   3. starts the API and the Vite dev server on 3928/3927 with a generated secret;
 *   4. runs the Playwright tests in `e2e/tests`;
 *   5. kills both processes, drops the database and removes the container.
 *
 * The database and ports can be overridden with E2E_DB, E2E_PG_PORT, E2E_APP_PORT and
 * E2E_SERVER_PORT. Set E2E_PG_CONTAINER to use an existing container instead of the disposable
 * one. `E2E_SERVER_ROOT` runs the API and migrations from another checkout (for a feature branch
 * whose server is not on main yet). `--keep-db` keeps the database and its container for
 * inspection; the processes are still killed.
 */

import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { spawn, spawnSync } from "bun";
import { chromium } from "playwright-core";
import { issueSession } from "../server/src/install-token";

const root = resolve(import.meta.dir, "..");
// The API and migrations can come from another worktree; the app and the tests stay here.
const serverRoot = process.env.E2E_SERVER_ROOT?.trim() || root;
const serverDir = join(serverRoot, "server");
// Disposable pgvector by default: the knowledge migration needs the extension, and 55433 belongs
// to the preview's database. Point E2E_PG_CONTAINER at an existing container to opt out.
// E2E_PG_NATIVE=1: a Postgres 17 + pgvector already running on this machine (no Docker), reached
// with the local psql; user openbot with trust auth on 127.0.0.1 (Shared/team/scripts/pg-teste.sh).
const nativePg = process.env.E2E_PG_NATIVE === "1";
const managedPg =
  !nativePg &&
  !process.env.E2E_PG_CONTAINER &&
  process.env.E2E_PG_MANAGED !== "0";
const container =
  process.env.E2E_PG_CONTAINER ?? `openbot-e2e-pg-${process.pid}`;
const dbName = process.env.E2E_DB ?? "openbot_test_sentinel";
const pgPort =
  process.env.E2E_PG_PORT ??
  (nativePg ? "55432" : managedPg ? "55460" : "55433");
const appPort = Number(process.env.E2E_APP_PORT ?? "3927");
const serverPort = Number(process.env.E2E_SERVER_PORT ?? "3928");
const computerPort = Number(process.env.E2E_COMPUTER_PORT ?? "5937");
const fakeModelPort = Number(process.env.E2E_FAKE_MODEL_PORT ?? "5938");
const adminEmail = process.env.E2E_ADMIN_EMAIL ?? "qa@turno.local";
const adminPassword =
  process.env.E2E_ADMIN_PASSWORD ?? "Sentinel-E2E-Admin-2026!";
const inviteePassword =
  process.env.E2E_INVITEE_PASSWORD ?? "Sentinel-E2E-User-2026!";
const keepDb = process.argv.includes("--keep-db");
const smokeMode =
  process.env.E2E_SMOKE === "1" || process.argv.includes("--smoke");
/*
 * The in-server scheduler (#194) is the only thing that fires routines when the worker is off.
 * A dedicated run disables the worker so the proof is the scheduler, not the older loop.
 */
const noRoutineWorker = process.env.E2E_NO_ROUTINE_WORKER === "1";
const edition =
  process.env.E2E_EDITION?.trim() === "personal" ? "personal" : "team";
const preview = process.env.E2E_PREVIEW === "1";
const logsDir = mkdtempSync(join(tmpdir(), "openbot-e2e-"));
/*
 * The L4 route sweep reads the server's mounted routes from a file the test-only preload writes.
 * Without one the sweep cannot run and failed every time (#514), so the runner always writes one
 * into this run's own directory; a caller may still name the path.
 */
const routeFile =
  process.env.E2E_ROUTE_FILE?.trim() || join(logsDir, "l4-routes.json");

/**
 * The model-accounts API needs the pinned Hermes runtime. Read the two paths from the caller's
 * environment first, then from the runtime's own file; if neither has them, the API test skips with
 * the reason instead of guessing an interpreter.
 */
function hermesRuntimeValue(name: string): string | undefined {
  const fromEnvironment = process.env[name]?.trim();
  if (fromEnvironment) return fromEnvironment;
  const file = join(homedir(), ".openbot", "hermes-runtime", "runtime.env");
  if (!existsSync(file)) return undefined;
  const line = readFileSync(file, "utf8")
    .split("\n")
    .find((candidate) => candidate.startsWith(`${name}=`));
  return line
    ?.slice(name.length + 1)
    .replace(/^['"]|['"]$/g, "")
    .trim();
}

if (!/^[a-zA-Z0-9_]+$/.test(dbName)) {
  throw new Error(`E2E_DB must be a simple database name, got: ${dbName}`);
}

type Process = ReturnType<typeof spawn>;
const started: Process[] = [];

function run(
  cmd: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string | undefined> } = {},
): string {
  const result = spawnSync({
    cmd: [cmd, ...args],
    cwd: options.cwd ?? root,
    env: options.env ?? process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    const stderr = result.stderr.toString().trim();
    const stdout = result.stdout.toString().trim();
    throw new Error(
      `${cmd} ${args.join(" ")} failed (${result.exitCode})\n${stderr || stdout}`,
    );
  }
  return result.stdout.toString();
}

function dockerValue(name: string): string {
  const value = run("docker", ["exec", container, "printenv", name]).trim();
  if (!value) throw new Error(`The container did not expose ${name}.`);
  return value;
}

const pgUser = managedPg || nativePg ? "openbot" : dockerValue("POSTGRES_USER");
const pgPassword =
  managedPg || nativePg ? "openbot" : dockerValue("POSTGRES_PASSWORD");
const databaseUrl =
  `postgres://${encodeURIComponent(pgUser)}:${encodeURIComponent(pgPassword)}` +
  `@127.0.0.1:${pgPort}/${dbName}`;

/*
 * ONE SECRET FOR THE SERVER AND THE SUITE (#452). A reset link is a signed token, and no mail sender
 * is configured here, so the only way for a test to follow a real link is to sign one with the key
 * the server verifies with. Handing the suite the same value is what `senha-205` needs to prove the
 * screen with a live token instead of a made-up string that the product correctly refuses.
 */
const authSecret = randomBytes(32).toString("hex");
/*
 * The personal edition's install secret (#425). The API refuses even the one person without it,
 * and the browser reaches it through Vite on another port, so the runner mints the window's own
 * signed cookie from this value (`e2e/support/install-cookie.ts`).
 */
const installToken = randomBytes(32).toString("base64url");
/*
 * The address the browser uses. Loopback for the suite; the LAN address when the same stack is
 * served as the #487 preview behind the password proxy, so Better Auth trusts that origin.
 */
const publicUrl =
  process.env.E2E_PUBLIC_URL?.trim() || `http://127.0.0.1:${appPort}`;
const baseEnv: Record<string, string | undefined> = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  OPENBOT_PERSISTENCE: "postgres",
  OPENBOT_PASSWORD_AUTH: "true",
  // The #302 signaling route must be mounted for the #476 gate test; the URL is a placeholder and
  // no signaling server is contacted by the suite.
  OPENBOT_SIGNALING_URL: "ws://127.0.0.1:3999/v1/signal",
  BETTER_AUTH_URL: publicUrl,
  BETTER_AUTH_SECRET: authSecret,
  // The routine worker authenticates with this at /internal/routines/run; without it the route
  // refuses every firing and no routine would ever run by itself.
  WORKER_SHARED_SECRET: randomBytes(32).toString("base64url"),
  KEY_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  INITIAL_ADMIN_EMAILS: adminEmail,
  HOST: "127.0.0.1",
  PORT: String(serverPort),
  SERVER_PORT: String(serverPort),
  OPENBOT_EDITION: edition,
  // The company package, as the preview runs: pt-BR by default and none of the fintech demo.
  TENANT_PACKAGE_DIR: new URL("../examples/empresa", import.meta.url).pathname,
  // Uploaded knowledge files belong to this run, not to the operator's home.
  KNOWLEDGE_DIR: join(logsDir, "knowledge"),
  /*
   * The admin model settings file belongs to this run too. A scenario that changes the default
   * used to write `~/.openbot/model-settings.env`, and the next run started with that installation
   * default instead of the person's plan — the #198 failure behind #213's scenario 1.
   */
  OPENBOT_MODEL_SETTINGS_FILE: join(logsDir, "model-settings.env"),
  OPENBOT_SEED_EMAIL: adminEmail,
  OPENBOT_SEED_NAME: "QA Turno QA",
  OPENBOT_SEED_PASSWORD: adminPassword,
  // The server preload writes the route list here; the L4 sweep reads it from the same place.
  E2E_ROUTE_FILE: routeFile,
  /*
   * The local page a scenario opens is served on loopback. The API refuses loopback as "the
   * deployment's own network" unless the deployment opts in, and this suite is a local deployment
   * on purpose. Never set this in a real installation.
   */
  AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS: "true",
  /*
   * Isolated single-operator e2e run: team edition refuses a shared computer without explicit
   * opt-in (#405). Accepted here because this disposable stack serves only the local test runner.
   */
  ALLOW_SHARED_COMPUTER: "1",
};

/*
 * The personal edition has nobody signing in and one shared computer. Its own validator refuses
 * password auth, Better Auth and a missing AGENT_COMPUTER_URL, so those values leave the environment
 * rather than being left to the team defaults above. The computer address never has to answer: the
 * connector screens never call it.
 */
if (edition === "personal") {
  for (const key of [
    "OPENBOT_PASSWORD_AUTH",
    "BETTER_AUTH_URL",
    "BETTER_AUTH_SECRET",
    "INITIAL_ADMIN_EMAILS",
    "ALLOW_SHARED_COMPUTER",
  ]) {
    delete baseEnv[key];
  }
  baseEnv.OPENBOT_SINGLE_USER = "true";
  baseEnv.OPENBOT_INSTALL_TOKEN = installToken;
  baseEnv.OPENBOT_PUBLIC_URL = `http://127.0.0.1:${appPort}`;
  baseEnv.AGENT_COMPUTER_URL = "http://127.0.0.1:59999";
}

// No real provider key from the caller's shell: this suite never sends a model call, and a leaked
// key would make the isolated run depend on somebody else's account.
for (const key of Object.keys(baseEnv)) {
  if (
    key.startsWith("INTELLIGENCE_") ||
    key.startsWith("CPK_") ||
    key === "COPILOTKIT_LICENSE_TOKEN" ||
    key === "OPENAI_API_KEY" ||
    key === "OPENAI_BASE_URL" ||
    key === "COPILOTKIT_OPENAI_API" ||
    key === "REVENDA_MODEL"
  ) {
    delete baseEnv[key];
  }
}

// The Hermes model-accounts worker. The API test skips when these are absent.
for (const name of [
  "HERMES_MODEL_ACCOUNTS_SOURCE",
  "HERMES_MODEL_ACCOUNTS_PYTHON",
] as const) {
  const value = hermesRuntimeValue(name);
  if (value) baseEnv[name] = value;
}

/*
 * Without Docker (E2E_PG_NATIVE=1) the tests still call `docker exec <container> psql …` to read
 * and seed the database; a stand-in `docker` first on PATH runs that psql on this machine's
 * Postgres instead (e2e/support/docker-shim/docker), so 33 test files need no change.
 */
const nativeShimEnv: Record<string, string> = nativePg
  ? {
      PATH: `${join(root, "e2e", "support", "docker-shim")}:${process.env.PATH ?? ""}`,
      E2E_PG_PORT: pgPort,
    }
  : {};

function psql(sql: string, database = "postgres"): void {
  if (nativePg) {
    run(
      process.env.E2E_PSQL ?? "/opt/homebrew/opt/postgresql@17/bin/psql",
      [
        "-h",
        "127.0.0.1",
        "-p",
        pgPort,
        "-U",
        pgUser,
        "-d",
        database,
        "-v",
        "ON_ERROR_STOP=1",
        "-c",
        sql,
      ],
      { env: { ...process.env, PGPASSWORD: pgPassword } },
    );
    return;
  }
  run("docker", [
    "exec",
    "-e",
    `PGPASSWORD=${pgPassword}`,
    container,
    "psql",
    "-h",
    "127.0.0.1",
    "-U",
    pgUser,
    "-d",
    database,
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    sql,
  ]);
}

/**
 * A leftover listener on the test port would make the suite talk to an older server while the new
 * one dies on EADDRINUSE. Fail with one sentence instead; the operator owns these ports.
 */
function assertPortFree(port: number): void {
  const result = spawnSync({
    cmd: ["lsof", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN"],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.stdout.toString().trim()) {
    throw new Error(
      `Port ${port} is already in use. Stop that process or set E2E_APP_PORT/E2E_SERVER_PORT/E2E_PG_PORT.`,
    );
  }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function startLogged(
  name: string,
  cmd: string,
  args: string[],
  cwd: string,
  env: Record<string, string | undefined>,
): { process: Process; logPath: string } {
  const logPath = join(logsDir, `${name}.log`);
  const line = `exec ${[cmd, ...args].map(shellQuote).join(" ")} >> ${shellQuote(logPath)} 2>&1`;
  const child = spawn({
    cmd: ["sh", "-c", line],
    cwd,
    env,
    stdout: "ignore",
    stderr: "ignore",
  });
  started.push(child);
  return { process: child, logPath };
}

async function waitForUrl(
  url: string,
  name: string,
  process: Process,
  logPath: string,
): Promise<void> {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (process.exitCode !== null) {
      throw new Error(
        `${name} exited before ${url} answered.\n${readFileSync(logPath, "utf8").slice(-3000)}`,
      );
    }
    try {
      const response = await fetch(url, { redirect: "manual" });
      if (response.status < 500) return;
    } catch {
      // not up yet
    }
    await Bun.sleep(500);
  }
  throw new Error(
    `${name} did not answer ${url} within 45s.\n${readFileSync(logPath, "utf8").slice(-3000)}`,
  );
}

/**
 * The account a test file signs in with (#543).
 *
 * Every file gets its own person, so the first-run card, the celebration, the agents it installs
 * and the AI account it seeds belong to nobody else. The files no longer need an execution order:
 * `start-262` can follow the file that installs an agent, and `parabens-504` can run before it.
 */
function accountEmailFor(file: string): string {
  const slug = basename(file, ".test.ts")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `e2e-${slug}@turno.local`;
}

/** A distinct display name; equal names would make a people picker ambiguous in the tests. */
function accountNameFor(file: string): string {
  return `E2E ${basename(file, ".test.ts")}`;
}

function suiteFiles(): string[] {
  /*
   * A stable order is kept for the rate limiter and the empty-state screens, but no file depends
   * for its data on being before or after another: the account is what separates them (#543).
   */
  const order = [
    // It carries the wrong-password check and must not inherit another file's extra sign-in on
    // the rate limiter.
    "flows.test.ts",
    "delivery.test.ts",
    "knowledge.test.ts",
    "caminho-real.test.ts",
  ];
  const smokeDefault =
    smokeMode && !process.env.E2E_ONLY ? order.join(",") : "";
  const only = (process.env.E2E_ONLY ?? smokeDefault)
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  return (
    readdirSync(join(root, "e2e/tests"))
      .filter((name) => name.endsWith(".test.ts"))
      /*
       * The scheduler proof (#194) needs the separate worker off, which the other files need on. It
       * runs only in its own pass (E2E_NO_ROUTINE_WORKER=1), so the full suite does not fail on it.
       */
      .filter((name) => noRoutineWorker || !name.startsWith("rotinas-194"))
      .filter(
        (name) => only.length === 0 || only.some((part) => name.includes(part)),
      )
      .sort((left, right) => {
        const a = order.indexOf(left);
        const b = order.indexOf(right);
        if (a === b) return left.localeCompare(right);
        return (a === -1 ? order.length : a) - (b === -1 ? order.length : b);
      })
      .map((name) => `e2e/tests/${name}`)
  );
}

/**
 * One test file at a time. Bun runs test files in parallel by default; the knowledge uploads make
 * usage costs that the empty Usage screen test must not see, and a file-level failure should not
 * take the other file's browser with it.
 */
function runTestFiles(env: Record<string, string | undefined>): number {
  let code = 0;
  const files = suiteFiles();
  /*
   * No file selected is a failure, not a pass. On 17/11 a verification ran with E2E_ONLY naming
   * only a file the filters dropped, ran nothing and exited 0, which read as green.
   */
  if (files.length === 0) {
    console.error(
      `e2e: no test file selected (E2E_ONLY=${process.env.E2E_ONLY ?? ""}); nothing was verified`,
    );
    return 1;
  }
  /*
   * A run against somebody else's instance (`E2E_TARGET_URL`) only has the account it was given;
   * the per-file people exist only in the disposable database this runner seeds.
   */
  const perFileAccounts =
    !process.env.E2E_TARGET_URL?.trim() && edition !== "personal";
  for (const file of files) {
    console.log(`e2e: ${file}`);
    const filter = process.env.E2E_TEST_FILTER?.trim();
    const result = spawnSync({
      cmd: [
        "bun",
        "test",
        "--preload",
        join(root, "e2e/support/install-cookie.ts"),
        file,
        ...(filter ? ["-t", filter] : []),
      ],
      cwd: root,
      env: {
        ...env,
        // Each file signs in as its own person (#543).
        ...(perFileAccounts ? { E2E_ADMIN_EMAIL: accountEmailFor(file) } : {}),
      },
      stdout: "inherit",
      stderr: "inherit",
    });
    if (result.exitCode !== 0) code = result.exitCode ?? 1;
  }
  return code;
}

async function stop(process: Process): Promise<void> {
  if (process.exitCode !== null) return;
  process.kill();
  await Promise.race([process.exited, Bun.sleep(5_000)]);
  if (process.exitCode === null) process.kill("SIGKILL");
}

/*
 * Against an already-running Turno (a VPS, or the disposable instance the installer proves): no
 * database to create, no servers to start, and above all no teardown. The suite is destructive by
 * design (it invites a person, creates a skill and changes the allowed models), so point this only
 * at a disposable instance.
 */
const targetUrl = process.env.E2E_TARGET_URL?.trim();
if (targetUrl) {
  const targetPassword = process.env.E2E_ADMIN_PASSWORD?.trim();
  if (!targetPassword) {
    console.error("e2e: E2E_TARGET_URL also needs E2E_ADMIN_PASSWORD.");
    process.exit(1);
  }
  console.log(`e2e: target ${targetUrl} (no local database or servers)`);
  // The app's preload in bunfig.toml imports the generated config; a clean worktree does not have
  // it yet. Generated with the company package, the same one the VPS image serves.
  console.log("e2e: app config");
  run("bun", ["scripts/generate-app-config.ts"], {
    env: { ...process.env, TENANT_PACKAGE_DIR: join(root, "examples/empresa") },
  });
  const startedAt = Date.now();
  const exitCode = runTestFiles({
    ...process.env,
    E2E_BASE_URL: targetUrl,
    E2E_ADMIN_EMAIL: adminEmail,
    E2E_ADMIN_PASSWORD: targetPassword,
    E2E_INVITEE_PASSWORD: inviteePassword,
    // For the reset flow: sign a token exactly as the server would, so the link is real (#452).
    E2E_BETTER_AUTH_SECRET: authSecret,
  });
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`e2e: finished in ${seconds}s, exit ${exitCode}`);
  process.exit(exitCode);
}

let server: Process | undefined;
let vite: Process | undefined;
let computer: Process | undefined;
let fakeModel: Process | undefined;
let worker: Process | undefined;

/** Start the disposable pgvector container and wait for it to accept connections. */
async function startManagedPostgres(): Promise<void> {
  assertPortFree(Number(pgPort));
  spawnSync({
    cmd: ["docker", "rm", "-f", "-v", container],
    stdout: "pipe",
    stderr: "pipe",
  });
  run("docker", [
    "run",
    "-d",
    "--name",
    container,
    "-e",
    "POSTGRES_USER=openbot",
    "-e",
    "POSTGRES_PASSWORD=openbot",
    "-e",
    "POSTGRES_DB=postgres",
    "-p",
    `127.0.0.1:${pgPort}:5432`,
    "pgvector/pgvector:pg17",
  ]);
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const ready = spawnSync({
      cmd: [
        "docker",
        "exec",
        container,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "openbot",
        "-d",
        "postgres",
      ],
      stdout: "pipe",
      stderr: "pipe",
    });
    if (ready.exitCode === 0) return;
    await Bun.sleep(500);
  }
  throw new Error(
    `Postgres ${container} did not accept connections on 127.0.0.1:${pgPort} within 30s.`,
  );
}

try {
  assertPortFree(appPort);
  assertPortFree(serverPort);
  if (managedPg) {
    console.log(`e2e: starting disposable pgvector ${container}`);
    await startManagedPostgres();
  }
  console.log(`e2e: database ${dbName} on 127.0.0.1:${pgPort}`);
  psql(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  psql(`CREATE DATABASE ${dbName}`);

  /*
   * A red run of the scheduler proof: hold the advisory lock the in-server scheduler needs, so it
   * cannot lead and no routine is swept. The lock lives on a psql session (\sleep keeps it open);
   * the worker must also be off (E2E_NO_ROUTINE_WORKER=1), or it would fire the routine anyway.
   */
  if (process.env.E2E_HOLD_ROUTINE_LOCK === "1") {
    console.log("e2e: holding the routines advisory lock");
    const lock = spawn({
      cmd: [
        "docker",
        "exec",
        container,
        "sh",
        "-c",
        `PGAPPNAME=vertice-hold-routines PGPASSWORD=${pgPassword} psql -h 127.0.0.1 -U ${pgUser} -d ${dbName} -v ON_ERROR_STOP=1 -c "select pg_advisory_lock(hashtext('openbot:routines:sweep')); select pg_sleep(900);"`,
      ],
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    started.push(lock);

    /*
     * Wait until the psql session really holds the lock. The scheduler starts after this block;
     * without the wait it can win the race, take the advisory lock first, and the "red" run passes.
     */
    let held = false;
    const lockDeadline = Date.now() + 30_000;
    while (Date.now() < lockDeadline) {
      const count = run("docker", [
        "exec",
        "-e",
        `PGPASSWORD=${pgPassword}`,
        container,
        "psql",
        "-h",
        "127.0.0.1",
        "-U",
        pgUser,
        "-d",
        dbName,
        "-tAc",
        "select count(*) from pg_locks l join pg_stat_activity a on a.pid = l.pid where l.locktype = 'advisory' and l.granted and a.application_name = 'vertice-hold-routines'",
      ]).trim();
      if (count === "1") {
        held = true;
        break;
      }
      await Bun.sleep(200);
    }
    if (!held)
      throw new Error(
        "the red run could not hold the routines advisory lock; refusing to call the scheduler proof red",
      );
  }

  // The app imports a generated module; a fresh worktree does not have it yet. Generated with the
  // same environment as the servers so the brand and default locale match the tested package.
  console.log("e2e: app config");
  run("bun", ["scripts/generate-app-config.ts"], { env: baseEnv });

  console.log(`e2e: migrations from ${serverDir}`);
  run("bun", ["scripts/migrate.ts"], {
    cwd: serverDir,
    env: baseEnv,
  });

  /*
   * ONE ACCOUNT PER TEST FILE (#543). The files that need an empty account (`start-262`) and the
   * ones that fill it (`parabens-504`) no longer share a person, so neither the order nor the
   * other files can change what they find. The original admin is seeded too: it is the address a
   * deployment's operator knows and some scenarios name it directly.
   */
  console.log("e2e: seed accounts");
  if (edition === "personal") {
    console.log("e2e: personal edition, no password account to seed");
  } else {
    const files = suiteFiles();
    const emails = [...new Set([adminEmail, ...files.map(accountEmailFor)])];
    run("bun", ["scripts/seed-user.ts"], {
      cwd: serverDir,
      env: {
        ...baseEnv,
        OPENBOT_SEED_EMAILS: emails.join(","),
        OPENBOT_SEED_NAMES: [
          baseEnv.OPENBOT_SEED_NAME ?? "QA Turno QA",
          ...files.map(accountNameFor),
        ].join(","),
      },
    });
    const inList = emails
      .map((email) => `'${email.replaceAll("'", "''")}'`)
      .join(", ");
    psql(
      `insert into user_roles (user_id, role)
       select id, 'admin' from users where email in (${inList})
       on conflict do nothing`,
      dbName,
    );
    /*
     * `E2E_ONE_PERSON=1` is the Mac's own case: one person on one computer. With two, the server
     * refuses every computer action on a shared computer, and a board task can't run its turn.
     * Before the server starts, because that refusal is decided at boot. One test file at a time.
     */
    if (process.env.E2E_ONE_PERSON === "1") {
      const person = files[0] ? accountEmailFor(files[0]) : adminEmail;
      psql(
        `insert into revoked_access (email, revoked_by)
         select lower(email), 'e2e' from users
         where lower(email) <> lower('${person.replaceAll("'", "''")}')
         on conflict do nothing`,
        dbName,
      );
    }
  }

  console.log("e2e: fake model and agent computer");
  // The fake model is its own process: the suite runs under spawnSync below, which blocks this
  // event loop, so a server started here could never answer the tests.
  assertPortFree(fakeModelPort);
  const fakeModelRun = startLogged(
    "fake-model",
    "bun",
    ["e2e/support/fake-model.ts"],
    root,
    { ...process.env, E2E_FAKE_MODEL_PORT: String(fakeModelPort) },
  );
  fakeModel = fakeModelRun.process;
  const fakeModelUrl = `http://127.0.0.1:${fakeModelPort}`;
  await waitForUrl(
    `${fakeModelUrl}/requests`,
    "fake model",
    fakeModel,
    fakeModelRun.logPath,
  );
  baseEnv.E2E_FAKE_MODEL_URL = fakeModelUrl;
  baseEnv.E2E_FAKE_MODEL_PORT = String(fakeModelPort);
  /*
   * THE INSTALLATION'S OWN KEY (#458). A deployment may run on its own credential rather than on
   * connected accounts, and the picker has to reach a model there too. Opt-in per run: the fake
   * model answers the installation's listing and chat, and nothing changes for a run that does not
   * ask for it.
   */
  if (process.env.E2E_INSTALLATION_KEY === "1") {
    baseEnv.OPENAI_BASE_URL = `${fakeModelUrl}/v1`;
    baseEnv.OPENAI_API_KEY = "sk-e2e-installation";
  }
  baseEnv.HERMES_MODEL_ACCOUNTS_HOME = join(logsDir, "hermes-accounts");
  /*
   * The agent computer launches Playwright's own Chromium, not the system browser. Without the
   * pinned revision every browser action answers 502 and the API turns that into 503, which reads
   * like an unavailable computer. Say what is missing before the run instead of after a timeout.
   */
  const computerBrowser = chromium.executablePath();
  if (!existsSync(computerBrowser)) {
    throw new Error(
      `The agent computer's Chromium is not installed at ${computerBrowser}.\n` +
        "Install the pinned browser first:\n" +
        "  bunx --bun playwright@1.62.1 install --no-shell chromium",
    );
  }
  const computerDir = join(root, "agent-computer");
  if (
    !existsSync(join(computerDir, "node_modules", "web-bot-auth")) ||
    !existsSync(join(computerDir, "node_modules", "playwright"))
  ) {
    console.log("e2e: installing agent-computer dependencies");
    run("bun", ["install", "--frozen-lockfile"], { cwd: computerDir });
  }
  assertPortFree(computerPort);
  const computerToken = randomBytes(32).toString("base64url");
  const computerWorkspace = mkdtempSync(
    join(tmpdir(), "openbot-e2e-computer-"),
  );
  const computerRun = startLogged(
    "computer",
    "bun",
    ["src/index.ts"],
    computerDir,
    {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(computerPort),
      COMPUTER_TOKEN: computerToken,
      WORKSPACE_DIR: computerWorkspace,
      PROFILES_DIR: join(computerWorkspace, "profiles"),
    },
  );
  computer = computerRun.process;
  await waitForUrl(
    `http://127.0.0.1:${computerPort}/health`,
    "computer",
    computer,
    computerRun.logPath,
  );
  baseEnv.AGENT_COMPUTER_URL = `http://127.0.0.1:${computerPort}`;
  baseEnv.COMPUTER_TOKEN = computerToken;
  baseEnv.E2E_COMPUTER_WORKSPACE = computerWorkspace;
  baseEnv.E2E_COMPUTER_PORT = String(computerPort);

  console.log(`e2e: API on ${serverPort}, app on ${appPort}`);
  const serverRun = startLogged(
    "server",
    "bun",
    [
      "--preload",
      "./tests/l4-route-capture.ts",
      "--preload",
      "../e2e/support/fake-upstreams.ts",
      "src/index.ts",
    ],
    serverDir,
    baseEnv,
  );
  server = serverRun.process;
  await waitForUrl(
    `http://127.0.0.1:${serverPort}/health`,
    "API",
    server,
    serverRun.logPath,
  );

  /*
   * The routine worker is what fires a due routine. A scheduler-proof run disables it: the API
   * server's own scheduler (#194) is then the only thing that can sweep, and a red run that also
   * holds its advisory lock proves the test is looking at the scheduler.
   */
  if (noRoutineWorker) {
    console.log("e2e: routine worker disabled (E2E_NO_ROUTINE_WORKER=1)");
  } else {
    console.log("e2e: routine worker");
    const workerRun = startLogged(
      "worker",
      "bun",
      ["src/index.ts"],
      join(root, "worker"),
      {
        ...process.env,
        DATABASE_URL: databaseUrl,
        SERVER_INTERNAL_URL: `http://127.0.0.1:${serverPort}`,
        WORKER_SHARED_SECRET: baseEnv.WORKER_SHARED_SECRET,
      },
    );
    worker = workerRun.process;
    await Bun.sleep(1_500);
    if (worker.exitCode !== null)
      throw new Error(
        `the routine worker exited at start.\n${readFileSync(
          workerRun.logPath,
          "utf8",
        ).slice(-2000)}`,
      );
  }

  if (preview) {
    console.log("e2e: building the app for preview");
    run("bun", ["run", "build"], { cwd: join(root, "app") });
  }
  const viteRun = startLogged(
    "vite",
    "bun",
    preview
      ? ["node_modules/vite/bin/vite.js", "preview"]
      : ["node_modules/vite/bin/vite.js"],
    join(root, "app"),
    {
      ...baseEnv,
      APP_PORT: String(appPort),
      SERVER_PORT: String(serverPort),
      ...(edition === "personal"
        ? {
            E2E_INSTALL_COOKIE: issueSession(installToken).value,
          }
        : {}),
    },
  );
  vite = viteRun.process;
  await waitForUrl(
    `http://127.0.0.1:${appPort}/api/capabilities`,
    "Vite",
    vite,
    viteRun.logPath,
  );
  /*
   * SERVE INSTEAD OF TEST (#487 preview). The same disposable stack, kept up for a person to open
   * on the phone: the app is built (`E2E_PREVIEW=1`), a seed script may create the demo
   * conversation, and the process waits for SIGINT/SIGTERM. The `finally` below still stops every
   * process and drops the database.
   */
  if (process.env.E2E_SERVE === "1") {
    const seed = process.env.E2E_SERVE_SEED?.trim();
    if (seed) {
      console.log(`e2e: seeding ${seed}`);
      const seeded = spawnSync({
        cmd: ["bun", seed],
        cwd: root,
        env: {
          ...baseEnv,
          E2E_BASE_URL: `http://127.0.0.1:${appPort}`,
          E2E_ADMIN_EMAIL: adminEmail,
          E2E_ADMIN_PASSWORD: adminPassword,
          E2E_DB_CONTAINER: container,
          E2E_DB_NAME: dbName,
          E2E_DB_USER: pgUser,
          E2E_DB_PASSWORD: pgPassword,
          ...nativeShimEnv,
        },
        stdout: "inherit",
        stderr: "inherit",
      });
      if (seeded.exitCode !== 0)
        throw new Error(`the seed ${seed} exited ${seeded.exitCode}`);
    }
    console.log(`e2e: serving http://127.0.0.1:${appPort} (Ctrl+C stops)`);
    await new Promise<void>((resolve) => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    });
  } else {
    console.log("e2e: running Playwright suite");
    const startedAt = Date.now();
    const exitCode = runTestFiles({
      ...baseEnv,
      E2E_BASE_URL: `http://127.0.0.1:${appPort}`,
      E2E_EDITION: edition,
      E2E_ADMIN_EMAIL: adminEmail,
      E2E_ADMIN_PASSWORD: adminPassword,
      E2E_INVITEE_PASSWORD: inviteePassword,
      // Signing a reset token needs the key the server verifies with (#452).
      E2E_BETTER_AUTH_SECRET: authSecret,
      E2E_DB_CONTAINER: container,
      E2E_DB_NAME: dbName,
      E2E_PG_PORT: pgPort,
      E2E_DB_USER: pgUser,
      E2E_DB_PASSWORD: pgPassword,
      ...nativeShimEnv,
      // The personal edition's browser contexts carry the same signed window cookie Vite proxies.
      ...(edition === "personal"
        ? { E2E_INSTALL_COOKIE: issueSession(installToken).value }
        : {}),
    });
    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(`e2e: finished in ${seconds}s, exit ${exitCode}`);
    if (exitCode !== 0) process.exitCode = exitCode;
  }
} catch (failure) {
  console.error("e2e: failed");
  console.error(failure instanceof Error ? failure.message : failure);
  process.exitCode = 1;
} finally {
  if (vite) await stop(vite);
  if (worker) await stop(worker);
  if (server) await stop(server);
  if (computer) await stop(computer);
  if (fakeModel) await stop(fakeModel);
  if (keepDb) {
    console.log(`e2e: kept database ${dbName} (logs in ${logsDir})`);
    if (managedPg) {
      console.log(
        `e2e: kept postgres ${container} on 127.0.0.1:${pgPort}; remove it with: docker rm -f -v ${container}`,
      );
    }
  } else {
    try {
      psql(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    } catch (failure) {
      console.error(
        `e2e: could not drop ${dbName}: ${
          failure instanceof Error ? failure.message : failure
        }`,
      );
    }
    if (managedPg) {
      spawnSync({
        cmd: ["docker", "rm", "-f", "-v", container],
        stdout: "pipe",
        stderr: "pipe",
      });
    }
  }
}
