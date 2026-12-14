import type { Page } from "playwright-core";
import { e2eConfig } from "../playwright.config";

/**
 * Sign in through the real form. The invitation acceptance page is still English (a known bug
 * tracked for Pixel), so this helper never asserts copy: it only uses the two input types and the
 * primary button's accessible name.
 */
export async function signIn(
  page: Page,
  email: string,
  password: string,
): Promise<void> {
  /*
   * The suite runs many files back to back from one machine, and Better Auth's limiter cannot
   * resolve a client IP in this environment: it falls back to one shared bucket per path. A long
   * run can therefore answer 429 to a sign-in that was fine a minute earlier. Wait for the window
   * and try once more, and say what the page showed if it still does not leave /sign.
   */
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.goto(`${e2eConfig.baseURL}/sign`, {
      waitUntil: "domcontentloaded",
    });
    await page.locator('input[type="email"]').fill(email);
    await page.locator('input[type="password"]').fill(password);
    const answered = page
      .waitForResponse(
        (response) =>
          response.url().includes("/api/auth/sign-in/email") &&
          response.request().method() === "POST",
        { timeout: 30_000 },
      )
      .catch(() => null);
    await page.getByRole("button", { name: /Entrar|Sign in/ }).click();
    const response = await answered;
    if (response?.status() === 429 && attempt === 0) {
      await page.waitForTimeout(61_000);
      continue;
    }
    try {
      await page.waitForFunction(
        () =>
          location.pathname === "/" ||
          location.pathname.startsWith("/onboarding"),
        null,
        { timeout: 120_000 },
      );
    } catch (error) {
      const body = (await page.locator("body").innerText()).slice(0, 600);
      throw new Error(
        `Sign-in as ${email} did not leave /sign (status ${
          response?.status() ?? "no response"
        }). Visible text: ${body}\n${error instanceof Error ? error.message : error}`,
      );
    }
    await page.waitForTimeout(500);
    return;
  }
  throw new Error(
    `Sign-in as ${email} was still rate limited after a full window.`,
  );
}

/**
 * Create a one-time invitation through Admin > People and read the link from the dialog. The
 * dialog exists only when the server advertises `peopleProvisioning`; a deployment without it
 * fails here with a sentence rather than creating a half account.
 */
export async function createInvite(
  adminPage: Page,
  email: string,
): Promise<string> {
  await adminPage.goto(`${e2eConfig.baseURL}/admin/people`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage
    .getByRole("button", { name: "Convidar", exact: true })
    .click();
  const dialog = adminPage.locator('[role="dialog"]');
  await dialog.locator('input[type="email"]').fill(email);

  const adminSwitch = adminPage.getByRole("switch", { name: "Administrador" });
  if ((await adminSwitch.getAttribute("aria-checked")) === "true") {
    await adminSwitch.click();
  }

  await adminPage
    .getByRole("button", { name: "Enviar convite", exact: true })
    .click();
  await adminPage
    .getByRole("heading", { name: "Convite criado", exact: true })
    .waitFor({ timeout: 30_000 });

  const link = (await dialog.locator("textarea").inputValue()).trim();
  if (!link.startsWith("http")) {
    throw new Error(`The invite dialog did not expose a link, got: ${link}`);
  }
  await adminPage
    .getByRole("button", { name: "Concluído", exact: true })
    .click();
  return link;
}

/**
 * Accept the one-time link and finish the account form. The page is English today; the helper does
 * not assert its copy. It leaves the browser at the sign-in screen (or already there), ready for
 * `signIn` with the password chosen here.
 */
export async function acceptInvite(
  page: Page,
  link: string,
  name: string,
  password: string,
): Promise<void> {
  await page.goto(link, { waitUntil: "domcontentloaded" });
  const nameField = page
    .locator('input:not([type="password"]):not([type="hidden"])')
    .first();
  await nameField.waitFor({ timeout: 10_000 }).catch(async () => {
    const body = (await page.locator("body").innerText()).slice(0, 600);
    throw new Error(
      `The invitation page did not show a name field. Visible text: ${body}`,
    );
  });
  await nameField.fill(name);
  await page.locator('input[type="password"]').nth(0).fill(password);
  await page.locator('input[type="password"]').nth(1).fill(password);
  await page
    .getByRole("button", { name: /Accept invitation|Aceitar convite/i })
    .click();
  await page.waitForTimeout(800);

  const goToSignIn = page.getByRole("button", {
    name: /Go to sign in|Ir para.*(entrar|login)/i,
  });
  if (await goToSignIn.count()) {
    await goToSignIn.click();
    await page.waitForTimeout(500);
  }
}
