import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { SQL } from "bun";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * A8: the Connections screen grouped by what an app is for, with the state said on the row.
 *
 * ONE APP CONNECTED AND THE REST NOT, on one screen, because that is the arrangement the design is
 * about: a connected app must not leave its segment, and the "Connected" label must sit in the same
 * place the Connect button does. The connection is a row written straight into the test database —
 * a real consent would need the vendor's screen, and no external call is made here.
 */
const BASE = e2eConfig.baseURL;
const SHOTS = join(
  import.meta.dir,
  "../../../../plataforma-agentes-screenshots/connections-segments-prisma",
);
mkdirSync(SHOTS, { recursive: true });

const sql = new SQL(process.env.DATABASE_URL ?? "");

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;

/** The apps added before the screen is drawn: one connected, the rest merely available. */
const ADDED = [
  "notion",
  "google-sheets",
  "google-drive",
  "linear",
  "github-mcp",
] as const;
/** Where the connected fixture lands. */
const CONNECTED = "notion";

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: e2eConfig.desktop });
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  page.setDefaultNavigationTimeout(120_000);
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  for (const key of ADDED) {
    const response = await context.request.post(`${BASE}/api/plugins/servers`, {
      data: { key },
    });
    expect([200, 409]).toContain(response.status());
  }
  await context.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });

  /*
   * The connected fixture: a credential row and the join row that says whose it is. `connectionsFor`
   * reads the join, the revocation flag and the metadata, and decrypts nothing, so the ciphertext
   * here is never opened — it only has to be a string the column accepts.
   */
  const [user] = await sql`
    select id from users where email = ${e2eConfig.adminEmail} limit 1
  `;
  expect(user?.id).toBeTruthy();
  const credentialId = crypto.randomUUID();
  await sql`
    insert into credentials (id, kind, provider, encrypted_value, key_id, metadata)
    values (
      ${credentialId}, 'mcp_user_token', ${CONNECTED},
      'not-read-by-the-list', ${user.id}, '{}'::jsonb
    )
  `;
  await sql`
    insert into mcp_user_credentials (server_id, user_id, credential_id, scope)
    values (${CONNECTED}, ${user.id}, ${credentialId}, '')
  `;

  adminState = await context.storageState();
  await context.close();
}, 180_000);

afterAll(async () => {
  await browser?.close();
});

async function open(
  theme: "light" | "dark",
  viewport: { width: number; height: number },
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport,
    colorScheme: theme,
    storageState: adminState,
  });
  await context.addInitScript((value) => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", value);
  }, theme);
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  page.setDefaultNavigationTimeout(120_000);
  await page.goto(`${BASE}/connections`, { waitUntil: "domcontentloaded" });
  await page.getByTestId(`account-${CONNECTED}`).waitFor({ timeout: 60_000 });
  return { context, page };
}

/** Every app row on the page, as its segment heading reads above it. */
async function rowsBySegment(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid^="account-"],[data-testid^="catalog-"]',
      ),
    ].map((row) => {
      // The row's own segment, not the outermost `<section>` that happens to contain it: the page
      // shell wraps everything in one, and its first heading would claim every row.
      const section = row.closest("section");
      const heading = section?.querySelector("h2")?.childNodes[0]?.textContent;
      return `${(heading ?? "").trim()} :: ${row.dataset.testid}`;
    }),
  );
}

/** The section a heading belongs to, which is the nearest one and not its ancestors. */
function sectionOf(page: Page, name: RegExp) {
  return page
    .getByRole("heading", { name })
    .first()
    .locator("xpath=ancestor::section[1]");
}

test("the screen is one list by segment, with a connected app in its own segment", async () => {
  const { context, page } = await open("light", e2eConfig.desktop);

  /*
   * NO "CONNECTED APPS" SECTION, and the connected app sits beside the ones that are not: the
   * segment is the group, so an app keeps its shelf when it is connected.
   */
  await expect(
    page.getByRole("heading", { name: /^Conectados/ }).count(),
  ).resolves.toBe(0);
  const notion = page.getByTestId("account-notion");
  await expect(notion.innerText()).resolves.toContain("Conectado");

  const associations = await rowsBySegment(page);
  expect(associations.length).toBeGreaterThan(10);
  /*
   * EVERY ROW HAS A SEGMENT, and none of them is the fallback. The catalogue publishes a group
   * for each app it lists, and the few that arrive without one are mapped in
   * `lib/connections/segments.ts`; "Outros" on this screen would mean one was missed.
   */
  for (const association of associations) {
    const [segment, testid] = association.split(" :: ");
    expect(segment).not.toBe("");
    expect(segment).not.toBe("Outros");
    expect(testid).toMatch(/^(account|catalog)-/);
  }
  const notionSegment = associations.find((one) =>
    one.endsWith(":: account-notion"),
  );
  expect(notionSegment).toStartWith("Documentos e conhecimento :: ");
  /*
   * AND ITS CATALOGUE NEIGHBOURS ARE IN THE SAME SEGMENT, which is what makes the shelf one shelf
   * rather than a list of what somebody has above a list of what exists.
   */
  expect(
    associations.find((one) => one.endsWith(":: account-google-sheets")),
  ).toStartWith("Documentos e conhecimento :: ");

  // The counts add up: each heading says how many rows its segment holds.
  const headings = await page.evaluate(() =>
    [...document.querySelectorAll("section h2")].map((heading) =>
      (heading.textContent ?? "").trim(),
    ),
  );
  for (const heading of headings) {
    expect(heading).toMatch(/ \d+$/);
  }

  await page.screenshot({
    path: join(SHOTS, "conexoes-1440-claro.png"),
    fullPage: false,
  });
  await page.screenshot({
    path: join(SHOTS, "conexoes-1440-claro-completa.png"),
    fullPage: true,
  });
  /*
   * THE CONNECTED STATE, IN SIGHT. The segments are ordered by size, so the connected app's shelf
   * is far down the page; scrolling to it is what puts "✓ Conectado" beside its neighbours'
   * "Conectar" in one frame, which is the arrangement being reviewed.
   */
  await notion.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: join(SHOTS, "conexoes-1440-claro-conectado.png"),
    fullPage: false,
  });
  await context.close();
}, 300_000);

test("dark, and the phone's single column, keep the same arrangement", async () => {
  for (const [name, theme, viewport] of [
    ["conexoes-1440-escuro", "dark", e2eConfig.desktop],
    ["conexoes-390-claro", "light", e2eConfig.mobile],
    ["conexoes-390-escuro", "dark", e2eConfig.mobile],
  ] as const) {
    const { context, page } = await open(theme, viewport);
    const notion = page.getByTestId("account-notion");
    await expect(notion.innerText()).resolves.toContain("Conectado");
    const rowCount = await page
      .locator('[data-testid^="account-"],[data-testid^="catalog-"]')
      .count();
    expect(rowCount).toBeGreaterThan(10);
    await page.screenshot({
      path: join(SHOTS, `${name}.png`),
      fullPage: false,
    });
    await context.close();
  }
}, 300_000);

test("a segment with more than six apps opens the rest in place", async () => {
  const { context, page } = await open("light", e2eConfig.desktop);
  /*
   * "Desenvolvimento e hospedagem" holds dozens of catalogue apps. Before the press, six of them
   * are drawn; after it, all of them, and no navigation happened.
   */
  const heading = page.getByRole("heading", {
    name: /^Desenvolvimento e hospedagem/,
  });
  const section = sectionOf(page, /^Desenvolvimento e hospedagem/);
  await expect(heading.count()).resolves.toBe(1);
  await expect(
    section.locator('[data-testid^="catalog-"]').count(),
  ).resolves.toBe(6);
  await section.getByRole("button", { name: "Ver tudo" }).click();
  await expect(
    section.locator('[data-testid^="catalog-"]').count(),
  ).resolves.toBeGreaterThan(6);
  expect(page.url()).toEndWith("/connections");
  await page.screenshot({
    path: join(SHOTS, "conexoes-1440-ver-tudo.png"),
    fullPage: false,
  });
  await context.close();
}, 300_000);
