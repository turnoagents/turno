import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "bun";
import { type Browser, chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";

const BASE = e2eConfig.baseURL;
const DIRECTORY = process.env.E2E_SCREENSHOT_DIR;

/**
 * A live reset token, made the way the server makes one (#452).
 *
 * THE TOKEN IS A ROW, NOT A SIGNATURE. `requestPasswordReset` writes
 * `verifications(identifier = "reset-password:<id>", value = <user id>)` and mails the id; the
 * route this screen calls reads that row back and redirects with the token when it is live. There
 * is no mail sender here, so the row is what has to be made — signing a JWT was the wrong model
 * and the server correctly refused it.
 *
 * Written through `psql`, the handle this suite already uses for the database it owns.
 */
function resetToken(): string {
  const token = randomBytes(18).toString("hex").slice(0, 24);
  const email = e2eConfig.adminEmail.replaceAll("'", "''");
  const container = process.env.E2E_DB_CONTAINER;
  const database = process.env.E2E_DB_NAME;
  const user = process.env.E2E_DB_USER;
  const password = process.env.E2E_DB_PASSWORD;
  if (!container || !database || !user || !password)
    throw new Error("the e2e database environment is incomplete");
  const sql =
    `insert into verifications (id, identifier, value, expires_at) ` +
    `select 'reset-452-${token}', 'reset-password:${token}', id, now() + interval '1 hour' ` +
    `from users where email = '${email}'`;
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
      "-tA",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      sql,
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(`psql failed: ${result.stderr.toString().slice(0, 400)}`);
  return token;
}

let browser: Browser;

/** The browser binary in the Playwright cache, whatever revision this machine has. */
function browserPath(): string | undefined {
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  try {
    const dir = readdirSync(cache)
      .filter((name) => name.startsWith("chromium_headless_shell-"))
      .sort()
      .at(-1);
    return dir
      ? join(
          cache,
          dir,
          "chrome-headless-shell-mac-arm64",
          "chrome-headless-shell",
        )
      : undefined;
  } catch {
    return undefined;
  }
}

beforeAll(async () => {
  browser = await chromium.launch({
    headless: true,
    executablePath: browserPath(),
  });
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

const ENGLISH = [
  "Reset your password",
  "Back to sign in",
  "Send reset link",
  "Set a new password",
  "Password changed",
  "Link no longer valid",
  "The two passwords don't match",
  "Confirm password",
  "New password",
  "Ask for a new link",
];

async function open(
  viewport: { width: number; height: number },
  theme: string,
) {
  const context = await browser.newContext({ baseURL: BASE, viewport });
  await context.addInitScript((value) => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", value);
  }, theme);
  return { context, page: await context.newPage() };
}

function expectPortuguese(body: string): void {
  for (const english of ENGLISH)
    expect(body, `English leaked: ${english}`).not.toContain(english);
}

test("as telas de recuperação falam português, inclusive erro e sucesso", async () => {
  const sizes = [
    ["1440", { width: 1440, height: 900 }],
    ["390", { width: 390, height: 844 }],
  ] as const;

  for (const [label, viewport] of sizes) {
    for (const theme of ["light", "dark"] as const) {
      const { context, page } = await open(viewport, theme);

      // The forgot screen, with a network failure so the error is on screen.
      await page.route("**/api/auth/request-password-reset**", (route) =>
        route.abort("failed"),
      );
      await page.goto(`${BASE}/forgot-password`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000,
      });
      await page
        .getByRole("heading", { name: "Redefinir sua senha" })
        .waitFor({ timeout: 20_000 });
      await page.getByLabel("E-mail").fill("qa@turno.local");
      await page
        .getByRole("button", { name: "Enviar link de redefinição" })
        .click();
      await page.getByRole("alert").waitFor({ timeout: 20_000 });
      expect(await page.getByRole("alert").innerText()).toContain(
        "Não foi possível falar",
      );
      expectPortuguese(await page.locator("body").innerText());
      if (DIRECTORY) {
        mkdirSync(DIRECTORY, { recursive: true });
        await page.screenshot({
          path: join(DIRECTORY, `205-esqueci-erro-${label}-${theme}.png`),
        });
      }

      // The success sentence the server's generic answer produces.
      await page.unroute("**/api/auth/request-password-reset**");
      await page.route("**/api/auth/request-password-reset**", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: "{}",
        }),
      );
      await page
        .getByRole("button", { name: "Enviar link de redefinição" })
        .click();
      await page
        .getByText("Se esse e-mail tiver uma conta")
        .waitFor({ timeout: 20_000 });
      expectPortuguese(await page.locator("body").innerText());

      /*
       * A REAL TOKEN (#452). The screen asks the server whether the link is live before it draws
       * the form (`GET /api/auth/reset-password/:token`, which answers a redirect), so a made-up
       * string correctly lands on "Link não é mais válido" — which is what this test used to expect
       * as a form, and why it failed. Signing a token with the deployment's own secret is the only
       * way to see the form here, and it is the same token the e-mailed link would carry.
       */
      await page.goto(
        `${BASE}/reset-password?token=${encodeURIComponent(resetToken())}`,
        { waitUntil: "domcontentloaded", timeout: 20_000 },
      );
      await page
        .getByRole("heading", { name: "Definir nova senha" })
        .waitFor({ timeout: 20_000 });
      await page.getByLabel("Nova senha").fill("12345678");
      await page.getByLabel("Confirmar senha").fill("87654321");
      await page
        .getByText("As duas senhas não coincidem.")
        .waitFor({ timeout: 20_000 });
      expectPortuguese(await page.locator("body").innerText());
      if (DIRECTORY) {
        await page.screenshot({
          path: join(DIRECTORY, `205-redefinir-erro-${label}-${theme}.png`),
        });
      }

      // A successful reset, answered by the mocked server.
      await page.route("**/api/auth/reset-password**", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: "{}",
        }),
      );
      await page.getByLabel("Confirmar senha").fill("12345678");
      await page.getByRole("button", { name: "Definir senha" }).click();
      await page
        .getByRole("heading", { name: "Senha alterada" })
        .waitFor({ timeout: 20_000 });
      expectPortuguese(await page.locator("body").innerText());

      // An expired link is the other way into the screen.
      await page.goto(`${BASE}/reset-password?error=INVALID_TOKEN`, {
        waitUntil: "domcontentloaded",
        timeout: 20_000,
      });
      await page
        .getByRole("heading", { name: "Link não é mais válido" })
        .waitFor({ timeout: 20_000 });
      await page
        .getByRole("button", { name: "Pedir um novo link" })
        .waitFor({ timeout: 20_000 });
      expectPortuguese(await page.locator("body").innerText());

      await context.close();
    }
  }
}, 240_000);
