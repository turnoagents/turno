import { afterAll, beforeAll, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * #397, the pictures the acceptance asks for: the main screens — Início, a conversation, Connections,
 * Settings, the sidebar — at 1440 and 390, light and dark, pt and en, so the same cells can be shot
 * after the old look's name is gone and compared pixel by pixel.
 *
 * Run it once on the base and once on the branch, with `CAPTURES_397` naming a different folder:
 * `CAPTURES_397=.../antes scripts/verify-e2e.sh e2e-screens-397`.
 */
const BASE = e2eConfig.baseURL;
const SHOTS = process.env.CAPTURES_397;
if (!SHOTS) throw new Error("CAPTURES_397 names the folder for the pictures");
mkdirSync(SHOTS, { recursive: true });

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let channelId = "";

const CELLS: {
  width: number;
  theme: "light" | "dark";
  locale: "pt-BR" | "en";
}[] = [];
for (const width of [1440, 390]) {
  for (const theme of ["light", "dark"] as const) {
    for (const locale of ["pt-BR", "en"] as const) {
      CELLS.push({ width, theme, locale });
    }
  }
}

const SCREENS: { name: string; path: string }[] = [
  { name: "inicio", path: "/" },
  { name: "conexoes", path: "/connections" },
  { name: "configuracoes", path: "/settings" },
];

beforeAll(async () => {
  browser = await chromium.launch();
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: e2eConfig.desktop,
  });
  const page = await context.newPage();
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  adminState = await context.storageState();

  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "QA 397",
      title: "Agente das telas",
      roleDescription: "Feito pelo teste da #397.",
      visibility: "private",
    },
  });
  if (![200, 201].includes(created.status()))
    throw new Error(`agent: ${created.status()}`);
  const agentId = ((await created.json()) as { agent: { id: string } }).agent
    .id;
  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (![200, 201].includes(channel.status()))
    throw new Error(`channel: ${channel.status()}`);
  channelId = ((await channel.json()) as { channel: { id: string } }).channel
    .id;

  await context.close();
}, 240_000);

afterAll(async () => {
  await browser.close();
});

async function cell(
  width: number,
  theme: "light" | "dark",
  locale: "pt-BR" | "en",
): Promise<BrowserContext> {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: { width, height: width === 390 ? 844 : 900 },
    storageState: adminState,
    colorScheme: theme,
    deviceScaleFactor: 1,
  });
  await context.addInitScript(
    ({ locale, theme }) => {
      localStorage.setItem("openbot.locale", locale);
      localStorage.setItem("openbot.theme", theme);
    },
    { locale, theme },
  );
  return context;
}

/**
 * The desktop app's own chrome, as `servers-menu.tsx` reads it. The menu only exists inside the
 * desktop, so a browser cell has to say it is one; `invoke("servers")` answers the list the real
 * app answers, in the same shape.
 */
async function asDesktop(page: Page) {
  await page.addInitScript(() => {
    (
      window as unknown as { __TAURI_INTERNALS__: unknown }
    ).__TAURI_INTERNALS__ = {
      invoke: async (command: string) => {
        if (command === "servers")
          return {
            servers: [
              {
                address: null,
                name: "This Mac",
                current: true,
                signedIn: true,
              },
              {
                address: "https://company.turnoagents.com",
                name: "Company",
                current: false,
                signedIn: true,
              },
            ],
          };
        return null;
      },
      transformCallback: () => 0,
    };
  });
}

/** Let the frame's own arrival animations finish before the shutter. */
async function settled(page: Page) {
  await page.waitForTimeout(2600);
}

test("the main screens, in every cell", async () => {
  const shots: string[] = [];
  for (const spec of CELLS) {
    const context = await cell(spec.width, spec.theme, spec.locale);
    const page = await context.newPage();
    for (const screen of SCREENS) {
      await page.goto(`${BASE}${screen.path}`, {
        waitUntil: "domcontentloaded",
      });
      await settled(page);
      const name = `${screen.name}-${spec.width}-${spec.theme}-${spec.locale}.png`;
      await page.screenshot({ path: join(SHOTS, name) });
      shots.push(name);
    }
    // A conversation, with its sidebar and composer.
    await page.goto(`${BASE}/channel/${channelId}`, {
      waitUntil: "domcontentloaded",
    });
    await settled(page);
    const chat = `conversa-${spec.width}-${spec.theme}-${spec.locale}.png`;
    await page.screenshot({ path: join(SHOTS, chat) });
    shots.push(chat);

    /*
     * The Servers menu (#387), which the #397 rename has to carry: open, in the desktop's own
     * chrome, at the same eight cells.
     */
    const desktop = await cell(spec.width, spec.theme, spec.locale);
    const shot = await desktop.newPage();
    await asDesktop(shot);
    await shot.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
    await settled(shot);
    const trigger = shot.getByTestId("ws-servers");
    if (await trigger.count()) {
      await trigger.click();
      await shot.getByTestId("ws-servers-menu").waitFor({ timeout: 10_000 });
      await shot.waitForTimeout(600);
      const servers = `servidores-${spec.width}-${spec.theme}-${spec.locale}.png`;
      await shot.screenshot({ path: join(SHOTS, servers) });
      shots.push(servers);
    }
    await desktop.close();
    await context.close();
  }
  writeFileSync(
    join(SHOTS, "telas.json"),
    `${JSON.stringify(shots, null, 2)}\n`,
  );
}, 900_000);
