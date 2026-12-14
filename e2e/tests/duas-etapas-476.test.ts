/**
 * #476 with a real Better Auth session and a real cookie.
 *
 * The unit suite calls the service; this file goes through the product: `/api/auth/sign-in/email`
 * sets the session cookie, every `/api/account/2fa` call carries it, and the #302 door
 * (`/api/connect/signaling-token`) answers 503 only while the account has no confirmed factor.
 *
 * TWO ACCOUNTS, because the gate is per account: the seeded administrator enrolls and is let
 * through; a second password account, created by the product's own seed script and given a role,
 * stays at 503. The administrator is disabled again at the end, so a full suite run does not leave
 * a factor behind.
 *
 * The socket close on disable is the same `disableRemoteForPerson` covered in
 * `server/tests/phone-access.test.ts`; this stack has no 3002 listener, so the unit there is the
 * honest place for the registry. Everything else here is the real HTTP path.
 */

import { afterAll, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { join, resolve } from "node:path";
import { spawnSync } from "bun";
import {
  type APIRequestContext,
  type APIResponse,
  request,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";

const ROOT = resolve(import.meta.dir, "../..");
const BASE = e2eConfig.baseURL;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? e2eConfig.adminEmail;
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "";
const SECOND_EMAIL = `e2e-2fa-${Date.now()}@turno.local`;
const SECOND_PASSWORD = "Sentinel-E2E-Second-2026!";

const contexts: APIRequestContext[] = [];

afterAll(async () => {
  for (const context of contexts.splice(0)) await context.dispose();
});

async function api(): Promise<APIRequestContext> {
  const context = await request.newContext({
    baseURL: BASE,
    extraHTTPHeaders: { origin: BASE },
  });
  contexts.push(context);
  return context;
}

async function signIn(
  context: APIRequestContext,
  email: string,
  password: string,
): Promise<void> {
  const response = await context.post("/api/auth/sign-in/email", {
    data: { email, password },
  });
  expect(response.status(), `sign-in for ${email}`).toBe(200);
  const me = await context.get("/api/me");
  expect(me.status(), `/api/me for ${email}`).toBe(200);
}

/** RFC 6238 with the library's own shape: the secret string is the HMAC key, UTF-8. */
function code(secret: string, at = Date.now()): string {
  const counter = Math.floor(at / 1000 / 30);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", secret).update(buffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const value =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(value % 1_000_000).padStart(6, "0");
}

function psql(sql: string): void {
  const container = process.env.E2E_DB_CONTAINER;
  const database = process.env.E2E_DB_NAME;
  const user = process.env.E2E_DB_USER;
  const password = process.env.E2E_DB_PASSWORD;
  if (!container || !database || !user || !password)
    throw new Error("the e2e database environment is incomplete");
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
      "-c",
      sql,
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(
      `psql failed: ${result.stderr.toString() || result.stdout.toString()}`,
    );
}

/** The product's own seed, with the same hasher Better Auth verifies with. */
function seedSecondAccount(): void {
  const port = process.env.E2E_PG_PORT;
  const database = process.env.E2E_DB_NAME;
  const user = process.env.E2E_DB_USER;
  const password = process.env.E2E_DB_PASSWORD;
  if (!port || !database || !user || !password)
    throw new Error("the e2e database environment is incomplete");
  const env: Record<string, string | undefined> = {
    ...process.env,
    DATABASE_URL: `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@127.0.0.1:${port}/${database}`,
    BETTER_AUTH_URL: BASE,
    BETTER_AUTH_SECRET:
      process.env.E2E_BETTER_AUTH_SECRET ??
      process.env.BETTER_AUTH_SECRET ??
      "e2e-second-account-secret-0123456789",
    OPENBOT_PASSWORD_AUTH: "true",
    INITIAL_ADMIN_EMAILS: SECOND_EMAIL,
    OPENBOT_SEED_EMAIL: SECOND_EMAIL,
    OPENBOT_SEED_PASSWORD: SECOND_PASSWORD,
    OPENBOT_SEED_NAME: "Second Person",
  };
  delete env.OPENBOT_SEED_CHANNEL_ID;
  const result = spawnSync({
    cmd: ["bun", "scripts/seed-user.ts"],
    cwd: join(ROOT, "server"),
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(
      `seed-user failed: ${result.stderr.toString() || result.stdout.toString()}`,
    );
}

async function signalingToken(
  context: APIRequestContext,
  deviceId: string,
): Promise<APIResponse> {
  return context.post("/api/connect/signaling-token", {
    data: { role: "phone", deviceId },
  });
}

test("a real cookie enrolls, confirms, replays and disables; the gate is per account", async () => {
  // A previous run of this file (or a full suite) may have left the factor on; the e2e database
  // is disposable, and this test owns the administrator's factor while it runs.
  psql(
    `delete from two_factor where user_id = (select id from users where email = '${ADMIN_EMAIL}');
     delete from two_factor_attempts where user_id = (select id from users where email = '${ADMIN_EMAIL}');
     delete from two_factor_replays where user_id = (select id from users where email = '${ADMIN_EMAIL}');
     delete from action_challenges where user_id = (select id from users where email = '${ADMIN_EMAIL}');
     delete from recovery_codes where user_id = (select id from users where email = '${ADMIN_EMAIL}');
     delete from two_factor_email_codes where user_id = (select id from users where email = '${ADMIN_EMAIL}')`,
  );
  const admin = await api();
  await signIn(admin, ADMIN_EMAIL, ADMIN_PASSWORD);

  // 1. The second account exists and has a role, but no factor.
  seedSecondAccount();
  psql(
    `insert into user_roles (user_id, role)
       select id, 'user' from users where email = '${SECOND_EMAIL}'
       on conflict do nothing`,
  );
  const second = await api();
  await signIn(second, SECOND_EMAIL, SECOND_PASSWORD);

  // Before enrolling, both accounts are refused by the #302 door.
  const preAdmin = await signalingToken(admin, "e2e-admin");
  const preSecond = await signalingToken(second, "e2e-second");
  expect(preAdmin.status()).toBe(503);
  expect(await preAdmin.json()).toMatchObject({
    code: "two_factor_required",
  });
  expect(preSecond.status()).toBe(503);
  expect(await preSecond.json()).toMatchObject({
    code: "two_factor_required",
  });

  // 2. Enroll over the real cookie: the password is checked by Better Auth itself.
  const enrolled = await admin.post("/api/account/2fa/enroll", {
    data: { password: ADMIN_PASSWORD },
  });
  expect(enrolled.status()).toBe(200);
  const secret = ((await enrolled.json()) as { secret: string }).secret;
  expect(secret.length).toBeGreaterThan(10);
  const first = await code(secret);
  const verified = await admin.post("/api/account/2fa/verify", {
    data: { code: first },
  });
  expect(verified.status()).toBe(200);
  expect(
    ((await verified.json()) as { recoveryCodes: string[] }).recoveryCodes,
  ).toHaveLength(10);
  const status = await admin.get("/api/account/2fa");
  expect(await status.json()).toMatchObject({ enabled: true });

  // The enrollment code spent its TOTP step. A new action needs the next one; wait the real
  // window instead of mocking the clock.
  await Bun.sleep(31_000);

  // 3. The administrator is through; the second account is still out.
  const postAdmin = await signalingToken(admin, "e2e-admin");
  expect(postAdmin.status()).toBe(200);
  expect(await postAdmin.json()).toMatchObject({
    signalingUrl: expect.any(String),
  });
  expect((await signalingToken(second, "e2e-second")).status()).toBe(503);

  // 4. A wrong code and a replayed code, through the real session.
  const challenge = async (action: string) =>
    admin.post(`/api/account/actions/${action}/challenge`, {
      data: { password: ADMIN_PASSWORD, deviceKeyThumbprint: "e2e-mac" },
    });
  const firstChallenge = await challenge("enable_remote");
  expect(firstChallenge.status()).toBe(200);
  const firstChallengeId = (
    (await firstChallenge.json()) as { challengeId: string }
  ).challengeId;
  const wrong = await admin.post("/api/account/actions/enable_remote/confirm", {
    data: { challengeId: firstChallengeId, code: "000000" },
  });
  expect(wrong.status()).toBe(401);
  expect(await wrong.json()).toMatchObject({ code: "invalid_code" });

  const right = await admin.post("/api/account/actions/enable_remote/confirm", {
    data: { challengeId: firstChallengeId, code: await code(secret) },
  });
  expect(right.status()).toBe(200);
  expect(
    ((await right.json()) as { token: string }).token.length,
  ).toBeGreaterThan(10);

  const replayChallenge = await challenge("enable_remote");
  const replayId = ((await replayChallenge.json()) as { challengeId: string })
    .challengeId;
  const replay = await admin.post(
    "/api/account/actions/enable_remote/confirm",
    { data: { challengeId: replayId, code: await code(secret) } },
  );
  expect(replay.status()).toBe(409);
  expect(await replay.json()).toMatchObject({ code: "code_replayed" });

  // 5. Disable with a fresh code. The next TOTP step is the only honest way; waiting is the
  //    real 30-second window, not a mocked clock.
  await Bun.sleep(31_000);
  const disableChallenge = await challenge("disable_2fa");
  expect(disableChallenge.status()).toBe(200);
  const disableId = ((await disableChallenge.json()) as { challengeId: string })
    .challengeId;
  const disabled = await admin.post("/api/account/2fa/disable", {
    data: { challengeId: disableId, code: await code(secret) },
  });
  expect(disabled.status()).toBe(200);
  expect(await (await admin.get("/api/account/2fa")).json()).toMatchObject({
    enabled: false,
  });
  expect((await signalingToken(admin, "e2e-admin")).status()).toBe(503);
}, 180_000);
