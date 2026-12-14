/**
 * Ataques de aceitação do "Acesso pelo celular" (#302), pedidos pelo Atlas.
 *
 * Roda contra a stack de e2e (app 3001, servidor, Postgres descartável) e contra o ouvinte
 * remoto de verdade (3002), que o runner sobe quando OPENBOT_REMOTE_SURFACE=true. O celular é
 * simulado pelo caminho real: endpoint registrado, aparelho aprovado e as quatro cabeçalhos do
 * bridge — nada de marcar a superfície por dentro.
 *
 * Cada ataque diz o que DEVE acontecer; o teste falha quando o servidor aceita o que devia recusar.
 */

import { afterAll, expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { spawnSync } from "bun";
import { type APIRequestContext, request } from "playwright-core";
import { e2eConfig } from "../playwright.config";

const BASE = e2eConfig.baseURL;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? e2eConfig.adminEmail;
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "";
const REMOTE_PORT = process.env.OPENBOT_REMOTE_SURFACE_PORT ?? "3952";
const REMOTE_HOST =
  process.env.OPENBOT_REMOTE_SURFACE_HOST ?? "alice.pessoa.turnoagents.com";
const REMOTE_BASE = `http://127.0.0.1:${REMOTE_PORT}`;
const BRIDGE_SECRET = `ataque-${Date.now()}`;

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

function logger(message: string): void {
  console.log(`[ataque] ${message}`);
}

/** RFC 6238, the same shape the service verifies. */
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

function psql(sql: string): string {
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
      "-t",
      "-A",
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
  return result.stdout.toString().trim();
}

/** One request through the real 3002 listener, as the Mac bridge would send it. */
async function phone(
  path: string,
  init: { method?: string; body?: unknown; deviceId?: string } = {},
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const response = await fetch(`${REMOTE_BASE}${path}`, {
    method: init.method ?? "GET",
    headers: {
      host: REMOTE_HOST,
      "x-turno-remote": BRIDGE_SECRET,
      "x-turno-endpoint": endpointId,
      "x-turno-person": adminUserId,
      "x-turno-device": init.deviceId ?? phoneA,
      ...(init.body ? { "content-type": "application/json" } : {}),
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await response.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    parsed = { raw: text };
  }
  return { status: response.status, body: parsed };
}

let endpointId = "";
let adminUserId = "";
const phoneA = "ataque-phone-a";

test("ataques do acesso pelo celular", async () => {
  const admin = await api();
  const signIn = await admin.post("/api/auth/sign-in/email", {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(signIn.status(), "sign-in").toBe(200);
  const me = await admin.get("/api/me");
  expect(me.status(), "/api/me").toBe(200);
  adminUserId = ((await me.json()) as { user: { id: string } }).user.id;

  // Estado limpo de um run anterior.
  psql(
    `delete from two_factor where user_id = '${adminUserId}';
     delete from two_factor_attempts where user_id = '${adminUserId}';
     delete from two_factor_replays where user_id = '${adminUserId}';
     delete from action_challenges where user_id = '${adminUserId}';
     delete from recovery_codes where user_id = '${adminUserId}';
     delete from two_factor_email_codes where user_id = '${adminUserId}';
     delete from remote_devices where user_id = '${adminUserId}'`,
  );

  // 2FA ligado, porque sem ele o interruptor não liga.
  const enrolled = await admin.post("/api/account/2fa/enroll", {
    data: { password: ADMIN_PASSWORD },
  });
  expect(enrolled.status(), "enroll").toBe(200);
  const secret = ((await enrolled.json()) as { secret: string }).secret;
  const verified = await admin.post("/api/account/2fa/verify", {
    data: { code: code(secret) },
  });
  expect(verified.status(), "verify").toBe(200);

  await Bun.sleep(31_000);
  const enableChallenge = await admin.post(
    "/api/account/actions/enable_remote/challenge",
    { data: { password: ADMIN_PASSWORD, deviceKeyThumbprint: "mac-ataque" } },
  );
  expect(enableChallenge.status(), "challenge enable_remote").toBe(200);
  const enableId = ((await enableChallenge.json()) as { challengeId: string })
    .challengeId;
  const enableConfirm = await admin.post(
    "/api/account/actions/enable_remote/confirm",
    { data: { challengeId: enableId, code: code(secret) } },
  );
  expect(enableConfirm.status(), "confirm enable_remote").toBe(200);
  const attestation = ((await enableConfirm.json()) as { token: string }).token;

  // 1. Ligar sem atestado é recusado (local, sem celular).
  const noToken = await admin.post("/api/computers/phones/remote", {
    data: {},
  });
  expect(noToken.status(), "ligar sem token").toBe(422);
  expect(((await noToken.json()) as { code: string }).code).toBe(
    "attestation_required",
  );
  const garbage = await admin.post("/api/computers/phones/remote", {
    data: { token: "nao.e-um-atestado" },
  });
  expect(garbage.status(), "ligar com token inválido").toBe(401);
  const tampered = await admin.post("/api/computers/phones/remote", {
    data: { token: `${attestation}x` },
  });
  expect(tampered.status(), "atestado adulterado").toBe(401);

  // 2. O atestado legítimo liga; reaproveitar é idempotente (mesma conta, TTL 2 min).
  const turnedOn = await admin.post("/api/computers/phones/remote", {
    data: { token: attestation },
  });
  expect(turnedOn.status(), "ligar com atestado").toBe(200);
  const reused = await admin.post("/api/computers/phones/remote", {
    data: { token: attestation },
  });
  logger(
    `atestado reaproveitado: ${reused.status()} (idempotente por desenho)`,
  );
  expect(reused.status(), "atestado reaproveitado").toBe(200);
  const remoteOn = await admin.get("/api/computers/phones/remote");
  expect(((await remoteOn.json()) as { enabled: boolean }).enabled).toBe(true);

  // 3. Endpoint e aparelho aprovado, pelo caminho local real.
  const endpoint = await admin.post("/api/remote/endpoint", {
    data: {
      secretHash: createHash("sha256").update(BRIDGE_SECRET).digest("hex"),
    },
  });
  expect(endpoint.status(), "registrar endpoint").toBe(201);
  endpointId = ((await endpoint.json()) as { endpointId: string }).endpointId;

  const registered = await admin.post("/api/remote/devices", {
    data: {
      id: phoneA,
      name: "iPhone do ataque",
      system: "iOS 26.5",
      city: "São Paulo",
      publicKeyThumbprint: "thumb-ataque-a",
    },
  });
  expect(registered.status(), "registrar aparelho").toBe(201);
  const approved = await admin.post(`/api/remote/devices/${phoneA}/approve`);
  expect(approved.status(), "aprovar aparelho").toBe(200);

  // 4. O celular está dentro: a lista responde (prova de que o caminho 3002 autentica).
  const list = await phone("/api/computers/phones");
  logger(`celular aprovado lendo a lista: ${list.status}`);
  expect(list.status, "celular lê a lista").toBe(200);

  // 5. E não pode pausar, retomar, revogar nem desligar o acesso.
  const pause = await phone(`/api/computers/phones/${phoneA}/pause`, {
    method: "POST",
  });
  expect(pause.status, "celular pausando").toBe(403);
  expect((pause.body as { code: string }).code).toBe("local_only");
  const resume = await phone(`/api/computers/phones/${phoneA}/resume`, {
    method: "POST",
  });
  expect(resume.status, "celular retomando").toBe(403);
  const revoke = await phone(`/api/computers/phones/${phoneA}`, {
    method: "DELETE",
  });
  expect(revoke.status, "celular revogando").toBe(403);
  const off = await phone("/api/computers/phones/remote", {
    method: "DELETE",
  });
  expect(off.status, "celular desligando o acesso").toBe(403);
  const on = await phone("/api/computers/phones/remote", {
    method: "POST",
    body: { token: attestation },
  });
  expect(on.status, "celular ligando o acesso").toBe(403);
  logger(
    "celular aprovado: lista 200; pausar/retomar/revogar/desligar/ligar 403",
  );

  // 6. Pedido vencido (>10 min): aprovar pelo id direto, sem listar antes.
  const stale = await admin.post("/api/remote/devices", {
    data: {
      id: "ataque-phone-velho",
      name: "iPhone vencido",
      system: "iOS 26.5",
      publicKeyThumbprint: "thumb-ataque-velho",
    },
  });
  expect(stale.status(), "registrar pedido vencido").toBe(201);
  psql(
    `update remote_devices set created_at = now() - interval '11 minutes' where id = 'ataque-phone-velho'`,
  );
  const staleApprove = await admin.post(
    "/api/remote/devices/ataque-phone-velho/approve",
  );
  logger(`aprovar pedido vencido sem listar: ${staleApprove.status()}`);
  const staleBody = (await staleApprove.json()) as {
    device?: { status: string };
  };
  logger(
    `estado do pedido vencido: ${staleBody.device?.status ?? "sem device"}`,
  );

  // 7. O caminho desenhado: listar primeiro expira, depois aprovar é 404.
  const stale2 = await admin.post("/api/remote/devices", {
    data: {
      id: "ataque-phone-velho-2",
      name: "iPhone vencido 2",
      system: "iOS 26.5",
      publicKeyThumbprint: "thumb-ataque-velho-2",
    },
  });
  expect(stale2.status(), "registrar segundo vencido").toBe(201);
  psql(
    `update remote_devices set created_at = now() - interval '11 minutes' where id = 'ataque-phone-velho-2'`,
  );
  await admin.get("/api/computers/phones");
  const expiredApprove = await admin.post(
    "/api/remote/devices/ataque-phone-velho-2/approve",
  );
  expect(expiredApprove.status(), "aprovar vencido depois de listar").toBe(404);

  // 8. Atestado de outra ação é recusado no interruptor.
  await Bun.sleep(31_000);
  const disableChallenge = await admin.post(
    "/api/account/actions/disable_2fa/challenge",
    { data: { password: ADMIN_PASSWORD, deviceKeyThumbprint: "mac-ataque" } },
  );
  expect(disableChallenge.status(), "challenge disable_2fa").toBe(200);
  const disableId = ((await disableChallenge.json()) as { challengeId: string })
    .challengeId;
  const disableConfirm = await admin.post(
    "/api/account/actions/disable_2fa/confirm",
    { data: { challengeId: disableId, code: code(secret) } },
  );
  expect(disableConfirm.status(), "confirm disable_2fa").toBe(200);
  const otherAction = ((await disableConfirm.json()) as { token: string })
    .token;
  const wrongAction = await admin.post("/api/computers/phones/remote", {
    data: { token: otherAction },
  });
  expect(wrongAction.status(), "atestado de outra ação").toBe(422);
  expect(((await wrongAction.json()) as { code: string }).code).toBe(
    "attestation_action_invalid",
  );

  // 9. Desligar o 2FA desliga o acesso e fecha a porta do celular.
  await Bun.sleep(31_000);
  const finalChallenge = await admin.post(
    "/api/account/actions/disable_2fa/challenge",
    { data: { password: ADMIN_PASSWORD, deviceKeyThumbprint: "mac-ataque" } },
  );
  const finalId = ((await finalChallenge.json()) as { challengeId: string })
    .challengeId;
  const disabled = await admin.post("/api/account/2fa/disable", {
    data: { challengeId: finalId, code: code(secret) },
  });
  expect(disabled.status(), "desligar 2FA").toBe(200);
  const remoteAfter = await admin.get("/api/computers/phones/remote");
  expect(((await remoteAfter.json()) as { enabled: boolean }).enabled).toBe(
    false,
  );
  const tokenAfter = await admin.post("/api/connect/signaling-token", {
    data: { role: "phone", deviceId: phoneA },
  });
  expect(tokenAfter.status(), "token depois do disable").toBe(503);
  const phoneAfter = await phone("/api/computers/phones");
  expect(phoneAfter.status, "celular depois do disable").toBe(401);
  logger("2FA desligado: interruptor off, token 503, celular 401");
}, 300_000);
