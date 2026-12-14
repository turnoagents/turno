/**
 * #293 — the approval card says the action in words with the app's mark, and the project counters
 * are singular and plural in both languages.
 *
 * The approval is a row in the real approvals inbox, over a real conversation and a real Bot; the
 * project list is served by the test because a disposable database has no project with the counts
 * the audit saw. The page, its rows and its i18n are the app's own.
 */
import { afterAll, beforeAll, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "bun";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? e2eConfig.adminEmail;
const ADMIN_PASSWORD =
  process.env.E2E_ADMIN_PASSWORD ?? e2eConfig.adminPassword;
const SHOTS = resolve(
  import.meta.dir,
  "../../../../turno/entregas/2026-11-18/293-prisma/capturas",
);
mkdirSync(SHOTS, { recursive: true });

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
    throw new Error(`psql failed: ${result.stderr.toString().slice(0, 800)}`);
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let agentId = "";
let channelId = "";
let userId = "";
let threadId = "";

const projects = {
  projects: [
    {
      id: "p-one",
      name: "Proposta da Marina",
      icon: "briefcase",
      description: "",
      owner: null,
      agentCount: 1,
      channelCount: 1,
      fileCount: 1,
      lastActivityAt: null,
      canManage: false,
    },
    {
      id: "p-two",
      name: "Lançamento",
      icon: "lightbulb",
      description: "",
      owner: null,
      agentCount: 2,
      channelCount: 2,
      fileCount: 2,
      lastActivityAt: null,
      canManage: false,
    },
  ],
};

const args = {
  recipient_email: "marina@exemplo.com",
  subject: "Re: Proposta de parceria",
  body: "Oi, Marina! Quinta tenho 10h ou 15h30. Qual prefere?",
};
const messages = [
  {
    id: "m293-1",
    role: "user",
    content: "Responda ao e-mail da Marina sobre a proposta.",
  },
  {
    id: "m293-2",
    role: "assistant",
    content: "Preparei a resposta para a sua aprovação.",
    toolCalls: [
      {
        id: "tc3",
        type: "function",
        function: {
          name: "GMAIL_SEND_EMAIL",
          arguments: JSON.stringify(args),
        },
      },
    ],
  },
];

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: e2eConfig.desktop });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  adminState = await context.storageState();

  const session = (await (
    await page.request.get(`${BASE}/api/auth/get-session`)
  ).json()) as { user?: { id?: string } };
  userId = session.user?.id ?? "";
  if (!userId) throw new Error("the admin session has no user id");

  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "QA-293",
      title: "Agente da Marina",
      roleDescription: "Agente de teste do cartão de aprovação.",
      visibility: "private",
    },
  });
  if (!created.ok()) throw new Error(await created.text());
  agentId = ((await created.json()) as { agent: { id: string } }).agent.id;

  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (!channel.ok()) throw new Error(await channel.text());
  channelId = ((await channel.json()) as { channel: { id: string } }).channel
    .id;
  threadId = `thread-293-${Date.now()}`;

  psql(
    `insert into intelligence_channel_mappings (user_id, channel_id, thread_id)
     values ('${userId}', '${channelId}', '${threadId}')
     on conflict (user_id, channel_id) do update set thread_id = excluded.thread_id;`,
  );
  psql(
    `insert into local_thread (id, user_id, agent_id, name, archived)
     values ('${threadId}', '${userId}', '${agentId}', 'Resposta para a Marina', false)
     on conflict (id) do nothing;`,
  );
  psql(
    `insert into local_thread_run (run_id, thread_id, agent_id, status, events, messages)
     values ('run-293', '${threadId}', '${agentId}', 'done', '[]'::jsonb, ${sqlString(JSON.stringify(messages))}::jsonb)
     on conflict (run_id) do update set messages = excluded.messages;`,
  );
  const action = {
    actorId: userId,
    botId: agentId,
    toolRef: "mcp/gmail/GMAIL_SEND_EMAIL",
    effect: "send",
    scope: "marina@exemplo.com",
    threadId,
    runId: "run-293",
    toolCallId: "tc3",
    actionDigest: "digest-293",
    args,
    target: {},
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "Sending something to other people asks you first.",
    },
  };
  psql(
    `insert into approval_requests (id, owner_user_id, run_id, tool_call_id, action_digest, action, status)
     values ('approval-293', '${userId}', 'run-293', 'tc3', 'digest-293', ${sqlString(JSON.stringify(action))}::jsonb, 'pending');`,
  );

  await context.close();
}, 300_000);

afterAll(async () => {
  await browser?.close();
  if (!agentId) return;
  psql(
    `delete from approval_requests where id = 'approval-293';
     delete from local_thread_run where run_id = 'run-293';
     delete from local_thread where id = '${threadId}';
     delete from intelligence_channel_mappings where channel_id = '${channelId}';
     delete from channel_memberships where channel_id = '${channelId}';
     delete from channel_agents where channel_id = '${channelId}';
     delete from channels where id = '${channelId}';
     delete from agents where id = '${agentId}';`,
  );
});

async function open(
  theme: "light" | "dark",
  viewport: { width: number; height: number },
  locale: "pt-BR" | "en",
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport,
    colorScheme: theme,
    storageState: adminState,
  });
  await context.addInitScript(
    ({ theme, locale }) => {
      localStorage.setItem("openbot.locale", locale);
      localStorage.setItem("openbot.theme", theme);
    },
    { theme, locale },
  );
  await context.route("**/api/projects", (route) =>
    route.fulfill({ json: projects }),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  return { context, page };
}

for (const [width, height, size] of [
  [1440, 1000, "1440"],
  [390, 900, "390"],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    for (const locale of ["pt-BR", "en"] as const) {
      const mode = `${size}-${theme === "light" ? "claro" : "escuro"}-${locale === "pt-BR" ? "pt" : "en"}`;
      test(`#293 approval and projects ${mode}`, async () => {
        const { context, page } = await open(theme, { width, height }, locale);
        try {
          await page.goto(`${BASE}/channel/${channelId}`, {
            waitUntil: "domcontentloaded",
          });
          const card = page.getByRole("region", {
            name: /Waiting for your approval|Aguardando sua aprovação/,
          });
          await card.waitFor({ timeout: 60_000 });
          await card.scrollIntoViewIfNeeded();
          const title =
            locale === "pt-BR" ? "Enviar e-mail · Gmail" : "Send email · Gmail";
          await card.getByText(title).waitFor({ timeout: 10_000 });
          if (!(await card.locator('[data-approval-mark="gmail"]').count()))
            throw new Error("the approval card has no Gmail mark");
          if ((await card.innerText()).includes("GMAIL_SEND_EMAIL"))
            throw new Error("the technical tool name is in the card");
          // The card arrives with a short entrance; a phone paints it a beat later.
          await page.waitForTimeout(400);
          await page.screenshot({
            path: join(SHOTS, `aprovacao-${mode}.png`),
          });

          await page.goto(`${BASE}/projects`, {
            waitUntil: "domcontentloaded",
          });
          /*
           * THE CARD THE FIGMA OF 10/12 DRAWS. Desktop counts are three labelled spans (agent,
           * conversation, file) with no dot between them; the phone card keeps two of them in one
           * line with a dot. The old single sentence stopped existing with the redesign, so this
           * follows each layout instead of pinning the card's old copy.
           */
          if (width >= 640) {
            const counts = (id: string) =>
              page.locator(`[data-project-card="${id}"]`);
            const one = counts("p-one");
            const two = counts("p-two");
            for (const text of locale === "pt-BR"
              ? ["1 agente", "1 conversa", "1 arquivo"]
              : ["1 agent", "1 conversation", "1 file"]) {
              await one.getByText(text, { exact: true }).waitFor({
                timeout: 60_000,
              });
            }
            for (const text of locale === "pt-BR"
              ? ["2 agentes", "2 conversas", "2 arquivos"]
              : ["2 agents", "2 conversations", "2 files"]) {
              await two.getByText(text, { exact: true }).waitFor({
                timeout: 10_000,
              });
            }
          } else {
            const one =
              locale === "pt-BR"
                ? "1 conversa · 1 arquivo"
                : "1 conversation · 1 file";
            const two =
              locale === "pt-BR"
                ? "2 conversas · 2 arquivos"
                : "2 conversations · 2 files";
            await page.getByText(one, { exact: true }).waitFor({
              timeout: 60_000,
            });
            await page.getByText(two, { exact: true }).waitFor({
              timeout: 10_000,
            });
          }
          await page.waitForTimeout(200);
          await page.screenshot({
            path: join(SHOTS, `projetos-${mode}.png`),
          });
        } finally {
          await context.close();
        }
      }, 300_000);
    }
  }
}
