/**
 * The demo conversation for the #487 iPhone preview (#487, Atlas).
 *
 * Runs inside `E2E_SERVE=1 bun e2e/run.ts`, against the disposable stack: signs in as the admin,
 * creates one Bot and one conversation, and seeds the messages the gesture needs — prose, a code
 * block wider than the phone, a table, an image, a link and a long answer. Nothing is sent to a
 * model, and every word is example data.
 */
import { spawnSync } from "bun";
import { chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";

/*
 * THE PUBLIC ADDRESS, WITH THE PREVIEW'S PASSWORD (#487, Atlas). The seed signs in through the
 * LAN proxy (HTTP Basic "previa:487"), not 127.0.0.1: Better Auth trusts the public origin and the
 * browser's cookies belong to it. The seed also finishes on "/" so the onboarding does not hold it.
 */
const PUBLIC = process.env.E2E_PUBLIC_URL?.trim() ?? "";
const BASE = PUBLIC || process.env.E2E_BASE_URL || e2eConfig.baseURL;
const httpCredentials = PUBLIC
  ? { username: "previa", password: "487" }
  : undefined;
const EMAIL = process.env.E2E_ADMIN_EMAIL ?? "qa@turno.local";
const PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "Sentinel-E2E-Admin-2026!";

const PROSE =
  "O relatório da semana está pronto. O ponto principal é que a página de projetos voltou a carregar em menos de dois segundos, e o motivo foi a consulta de conversas que rodava duas vezes por cartão.";
const CODE =
  "```\nconst consulta = await listarProjetos();\nconst total = consulta.items.length;\nconsole.log(total);\n```";
const TABLE =
  "| Página | Antes | Depois |\n| --- | --- | --- |\n| Projetos | 1,8 s | 1,2 s |\n| Conversas | 1,1 s | 0,8 s |";
const LONG = `${PROSE}\n\n${CODE}\n\n${TABLE}\n\nO que mudou:\n\n- a lista passou a reutilizar a primeira leitura;\n- o painel não pede novamente o que já está na tela;\n- a prévia de arquivo tem o próprio estado de carregamento.\n\nNada disso toca o que já estava publicado; é só a próxima entrega. ${PROSE}`;

function psql(sql: string): string {
  const container = process.env.E2E_DB_CONTAINER;
  const database = process.env.E2E_DB_NAME;
  const user = process.env.E2E_DB_USER;
  const password = process.env.E2E_DB_PASSWORD;
  if (!container || !database || !user || !password)
    throw new Error("the preview database environment is incomplete");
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

function messages(): unknown[] {
  return [
    {
      id: "previa-user-1",
      role: "user",
      content: "Como ficou o relatório da semana?",
    },
    { id: "previa-bot-1", role: "assistant", content: PROSE },
    { id: "previa-user-2", role: "user", content: "E o prazo?" },
    { id: "previa-bot-short", role: "assistant", content: "Sexta-feira." },
    {
      id: "previa-user-3",
      role: "user",
      content: "Pode revisar agora? Quero ver o código e a tabela.",
    },
    { id: "previa-bot-long", role: "assistant", content: LONG },
    {
      id: "previa-bot-media",
      role: "assistant",
      content:
        "O painel está em [example.com/painel](https://example.com/painel).\n\n![Painel da semana](https://placehold.co/600x300/png?text=Painel+da+semana)",
    },
    { id: "previa-user-4", role: "user", content: "Obrigado." },
    {
      id: "previa-bot-end",
      role: "assistant",
      content: "De nada. Está pronto.",
    },
  ];
}

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ baseURL: BASE, httpCredentials });
  const page = await context.newPage();
  await page.goto(`${BASE}/sign`, { waitUntil: "domcontentloaded" });
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.getByRole("button", { name: /Entrar|Sign in/ }).click();
  await page.waitForFunction(
    () =>
      location.pathname === "/" || location.pathname.startsWith("/onboarding"),
    null,
    { timeout: 120_000 },
  );
  if (new URL(page.url()).pathname.startsWith("/onboarding")) {
    /* The admin is seeded with a name; "/" is the conversation list the person opens. */
    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  }
  await page.waitForTimeout(500);
  const session = (await (
    await page.request.get(`${BASE}/api/auth/get-session`)
  ).json()) as { user?: { id?: string } };
  const userId = session.user?.id;
  if (!userId) throw new Error("the preview session has no user id");

  const agent = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "Marta",
      title: "Conversa longa",
      roleDescription: "Responde com calma.",
      visibility: "private",
    },
  });
  if (![200, 201].includes(agent.status()))
    throw new Error(`agent: ${agent.status()}`);
  const agentId = ((await agent.json()) as { agent: { id: string } }).agent.id;

  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (![200, 201].includes(channel.status()))
    throw new Error(`channel: ${channel.status()}`);
  const body = (await channel.json()) as {
    channel: { id: string; threadId?: string };
  };
  const channelId = body.channel.id;
  const threadId = body.channel.threadId ?? "";
  if (!threadId) throw new Error("the preview channel has no thread");

  const rows = JSON.stringify(messages()).replaceAll("'", "''");
  psql(
    `insert into intelligence_channel_mappings (user_id, channel_id, thread_id)
     values ('${userId}', '${channelId}', '${threadId}')
     on conflict (user_id, channel_id) do update set thread_id = excluded.thread_id;
     insert into local_thread (id, user_id, agent_id, name, archived, created_at, updated_at, last_run_at)
     values ('${threadId}', '${userId}', '${agentId}', 'Prévia da #487', false, now(), now(), now())
     on conflict (id) do nothing;
     insert into local_thread_run (run_id, thread_id, agent_id, status, events, messages, created_at)
     values ('run_previa_487', '${threadId}', '${agentId}', 'done', '[]'::jsonb, '${rows}'::jsonb, now())
     on conflict (run_id) do update set messages = excluded.messages, status = 'done'`,
  );

  console.log(`previa: conversa pronta em /channel/${channelId}`);
} finally {
  await browser.close();
}
