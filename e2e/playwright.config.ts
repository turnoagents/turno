/**
 * Settings shared by the Playwright end-to-end suite.
 *
 * The repository has no `@playwright/test` runner: it already ships `playwright-core` and uses
 * `bun test` for every other suite. `e2e/run.ts` owns the isolated database and the two dev
 * processes; the tests here only ever talk to the URL below. Keeping the values in one module means
 * a port change does not have to be repeated in every test.
 *
 * The suite never points at the user's preview (3907). `run.ts` always creates
 * `openbot_test_sentinel` and starts its own server and Vite on 3927/3928.
 */
export const e2eConfig = {
  baseURL: process.env.E2E_BASE_URL ?? "http://127.0.0.1:3927",
  edition: process.env.E2E_EDITION === "personal" ? "personal" : "team",
  adminEmail: process.env.E2E_ADMIN_EMAIL ?? "qa@turno.local",
  adminPassword: process.env.E2E_ADMIN_PASSWORD ?? "",
  inviteePassword:
    process.env.E2E_INVITEE_PASSWORD ?? "Sentinel-E2E-User-2026!",
  desktop: { width: 1920, height: 1080 },
  mobile: { width: 390, height: 844 },
} as const;
