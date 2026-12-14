/**
 * The install cookie a real window carries, for the e2e browser (#425).
 *
 * A packaged Turno sets `turno-install` with `/api/install/enter` and the window carries it on both
 * the page's requests and the sockets it opens. The e2e app and API are two ports, so the runner
 * mints the same signed cookie from the same secret and passes it here; every browser context gets
 * it before the first navigation. Unset in every other run, where this module does nothing.
 *
 * Loaded with `--preload` because the test files launch their own browsers; wrapping `newContext`
 * is the one place they all pass through.
 */
import { type BrowserContext, chromium } from "playwright-core";

const value = process.env.E2E_INSTALL_COOKIE?.trim();
const cookie = value
  ? {
      name: "turno-install",
      value,
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
      sameSite: "Lax" as const,
    }
  : null;

async function withInstallCookie(context: BrowserContext) {
  if (cookie) await context.addCookies([cookie]);
  return context;
}

if (cookie) {
  const launch = chromium.launch.bind(chromium);
  chromium.launch = async (...args) => {
    const browser = await launch(...args);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (...contextArgs) =>
      withInstallCookie(await newContext(...contextArgs));
    return browser;
  };
  const persistent = chromium.launchPersistentContext.bind(chromium);
  chromium.launchPersistentContext = async (...args) =>
    withInstallCookie(await persistent(...args));
}
