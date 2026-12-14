import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "bun";
import type { Page } from "playwright-core";

const ROOT = resolve(import.meta.dir, "../..");

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** Run a single SQL statement against the disposable E2E Postgres and return trimmed stdout. */
export function psqlE2e(sql: string): string {
  const container = process.env.E2E_DB_CONTAINER;
  const database = process.env.E2E_DB_NAME;
  const user = process.env.E2E_DB_USER;
  const password = process.env.E2E_DB_PASSWORD;
  if (!database || !user || !password)
    throw new Error("the e2e database environment is incomplete");
  if (process.env.E2E_PG_NATIVE === "1") {
    const port = process.env.E2E_PG_PORT ?? "55432";
    const result = spawnSync({
      cmd: [
        process.env.E2E_PSQL ?? "/opt/homebrew/opt/postgresql@17/bin/psql",
        "-h",
        "127.0.0.1",
        "-p",
        port,
        "-U",
        user,
        "-d",
        database,
        "-v",
        "ON_ERROR_STOP=1",
        "-q",
        "-tAc",
        sql,
      ],
      env: { ...process.env, PGPASSWORD: password },
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0)
      throw new Error(`psql failed: ${result.stderr.toString().slice(0, 500)}`);
    return result.stdout.toString().trim();
  }
  if (!container) throw new Error("the e2e database environment is incomplete");
  const result = spawnSync({
    cmd: [
      "docker",
      "exec",
      "-e",
      `PGPASSWORD=${password}`,
      container,
      "psql",
      "-h",
      "127.0.0.1",
      "-U",
      user,
      "-d",
      database,
      "-v",
      "ON_ERROR_STOP=1",
      "-q",
      "-tAc",
      sql,
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(`psql failed: ${result.stderr.toString().slice(0, 500)}`);
  return result.stdout.toString().trim();
}

/** Look up a seeded user's id by email before signing in so fixtures exist before `/api/models` caches. */
export function userIdForEmail(email: string): string {
  const id =
    psqlE2e(
      `select id from users where lower(email) = lower(${sqlLiteral(email)}) limit 1`,
    )
      .split(/\r?\n/)
      .find((line) => line.trim().length > 0)
      ?.trim() ?? "";
  if (!id) throw new Error(`seeded user not found for email: ${email}`);
  return id;
}

/** Add one fake `openai-codex` credential in the Hermes vault home of `identity` ("person:<id>" or "company"). */
export function addFakePlanPoolEntry(identity: string, label: string): string {
  const homeRoot = process.env.HERMES_MODEL_ACCOUNTS_HOME;
  const source = process.env.HERMES_MODEL_ACCOUNTS_SOURCE;
  const python = process.env.HERMES_MODEL_ACCOUNTS_PYTHON;
  if (!homeRoot || !source || !python)
    throw new Error("the Hermes model-account runtime is not configured");
  const home = join(
    homeRoot,
    createHash("sha256").update(identity).digest("hex"),
  );
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(home, "config.yaml"),
    "auth:\n  adopt_external_logins: false\n",
    { mode: 0o600 },
  );
  const script = join(ROOT, "server/scripts/hermes-model-accounts.py");
  const payload = JSON.stringify({ apiKey: "fake-plan-key", label });
  const add = spawnSync({
    cmd: [python, "-I", script, source, "openai-codex", "add"],
    stdin: new TextEncoder().encode(payload),
    env: {
      ...process.env,
      HOME: home,
      HERMES_HOME: home,
      HERMES_DISABLE_LAZY_INSTALLS: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (add.exitCode !== 0)
    throw new Error(
      `the fake plan was not added: ${add.stderr.toString().slice(0, 500)}`,
    );
  const parsed = JSON.parse(add.stdout.toString()) as { createdId?: string };
  if (!parsed.createdId)
    throw new Error(
      `the fake plan returned no entry: ${add.stdout.toString()}`,
    );
  return parsed.createdId;
}

/** Insert a `model_accounts` row for an existing Hermes pool entry and return its `id`. */
export function insertFakePlanRow(input: {
  ownerType: "person" | "company";
  userId?: string;
  poolEntryId: string;
  label: string;
  accountIdentifier?: string;
}): string {
  const owner =
    input.ownerType === "person" ? sqlLiteral(input.userId ?? "") : "null";
  const identifier = input.accountIdentifier
    ? sqlLiteral(input.accountIdentifier)
    : "null";
  const raw = psqlE2e(
    `insert into model_accounts (owner_type, owner_user_id, provider, label, kind, pool_entry_id, account_identifier, priority, status)
     values (${sqlLiteral(input.ownerType)}, ${owner}, 'openai-codex', ${sqlLiteral(input.label)}, 'subscription', ${sqlLiteral(input.poolEntryId)}, ${identifier}, 0, 'ok')
     returning id`,
  );
  const accountId =
    raw
      .split(/\r?\n/)
      .find((line) => line.trim().length > 0)
      ?.trim() ?? "";
  if (!accountId)
    throw new Error(`insert into model_accounts returned no id: ${raw}`);
  return accountId;
}

/**
 * Seed the user's fake `openai-codex` plan (and optionally the company's) BEFORE `signIn`, so the
 * initial `/` load does not warm `actorCatalogues` with zero accounts for 30 s.
 */
export function seedFakePlanForEmail(
  email: string,
  options: { label?: string; includeCompany?: boolean } = {},
): { userId: string; accountId: string } {
  const label = options.label ?? "Conta 1";
  const userId = userIdForEmail(email);
  const accountId = insertFakePlanRow({
    ownerType: "person",
    userId,
    poolEntryId: addFakePlanPoolEntry(`person:${userId}`, label),
    label,
  });
  if (options.includeCompany) {
    insertFakePlanRow({
      ownerType: "company",
      poolEntryId: addFakePlanPoolEntry("company", "Conta da empresa"),
      label: "Conta da empresa",
    });
  }
  return { userId, accountId };
}

type ModelsResponse = {
  usable?: boolean;
  default?: string;
  models?: Array<{ id?: string; account?: { id?: string } }>;
};

/**
 * Wait until `/api/models` reports `modelId` as the default the next Bot inherits.
 *
 * The catalogue keeps its answer for 30 s (`ACTOR_CACHE_MS`), so saving the deployment default right
 * after a read is not visible until that window expires. Polling is the honest wait: it returns as
 * soon as the server rebuilt the catalogue, and it never shortens the product's cache.
 */
export async function waitForDefaultModel(
  page: Page,
  base: string,
  modelId: string,
): Promise<void> {
  const started = Date.now();
  let last = "no answer";
  while (Date.now() - started < 40_000) {
    const response = await page.request.get(`${base}/api/models`);
    if (response.ok()) {
      const body = (await response.json()) as ModelsResponse;
      last = `default=${body.default ?? "none"} usable=${String(body.usable)}`;
      if (body.default === modelId && body.usable !== false) return;
    } else {
      last = `status=${response.status()}`;
    }
    await Bun.sleep(500);
  }
  throw new Error(`the default never became ${modelId} (${last})`);
}

/**
 * Wait until `/api/models` reports `usable: true` and lists `modelId` under `accountId`.
 * Returns immediately when already listed; if the 2 s cold proxy cap populated the 30 s actor
 * cache before the proxy responded, waits once for the window to expire and polls again.
 */
export async function waitForFakePlanListed(
  page: Page,
  base: string,
  accountId: string,
  modelId = "gpt-6-luna",
): Promise<void> {
  const started = Date.now();
  let waitedForExpiry = false;
  let lastSummary = "no response yet";
  while (Date.now() - started < 75_000) {
    const response = await page.request.get(`${base}/api/models`);
    if (response.ok()) {
      const body = (await response.json()) as ModelsResponse;
      const models = body.models ?? [];
      lastSummary = `usable=${String(body.usable)} models=${models
        .map((m) => `${m.id ?? "?"}@${m.account?.id ?? "none"}`)
        .join(",")}`;
      const listed = models.some(
        (model) => model.id === modelId && model.account?.id === accountId,
      );
      if (body.usable !== false && listed) return;
    } else {
      lastSummary = `status=${response.status()}`;
    }
    if (!waitedForExpiry && Date.now() - started > 3_000) {
      waitedForExpiry = true;
      await Bun.sleep(31_000);
    } else {
      await Bun.sleep(500);
    }
  }
  throw new Error(
    `the actor catalogue never listed ${modelId} for account ${accountId} (${lastSummary})`,
  );
}
