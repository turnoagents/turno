#!/usr/bin/env bun
/**
 * The pictures of "Access from a phone" (`#302`), from the app running against the e2e stack.
 *
 * No interception: the phones are created through the server's own routes
 * (`POST /api/remote/devices`, `approve`, `pause`, `revoke`), so every picture is the screen with
 * data that really exists. The one state that cannot be produced on demand is the waiting request —
 * it appears when a device announces itself — so it is created and photographed at once, inside the
 * ten-minute window the server gives it.
 *
 * `E2E_BASE_URL` points at the stack (see `bun e2e/run.ts`). It signs in with the seed's admin,
 * finishes onboarding, and reuses the session in every context.
 */
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type BrowserContext, chromium } from "playwright-core";

const root = join(import.meta.dir, "..");
const base = process.env.E2E_BASE_URL?.trim() ?? "http://127.0.0.1:3937";
const out = process.argv[2] ?? join(root, "capturas");
// A suffix per run: an id reused from an earlier run keeps its first owner (upsert), so a fresh
// id is the only way to be sure the phone is ours.
const runId = Date.now().toString(36).slice(-5);
mkdirSync(out, { recursive: true });

const DEVICES = [
  { id: "seed-iphone", name: "iPhone de Ana", system: "iOS 19" },
  { id: "seed-pixel", name: "Pixel 9 de Ana", system: "Android 16" },
  { id: "seed-ipad", name: "iPad de Ana", system: "iPadOS 19" },
];

type Scenario =
  | "vazio"
  | "aparelhos"
  | "pendente"
  | "chave-nova"
  | "firewall"
  | "desligado";
const scenarios: Scenario[] = [
  "vazio",
  "aparelhos",
  "pendente",
  "chave-nova",
  "firewall",
  "desligado",
];
const sizes = [
  { label: "1440", width: 1440, height: 1000 },
  { label: "390", width: 390, height: 844 },
];
const themes = ["claro", "escuro"] as const;
const languages = [
  { label: "pt", value: "pt-BR" },
  { label: "en", value: "en" },
];

const browser = await chromium.launch({ headless: true });

// ---- the session, once -------------------------------------------------------
const signIn = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
});
const page = await signIn.newPage();
await page.goto(`${base}/sign`, { waitUntil: "domcontentloaded" });
await page
  .locator('input[type="email"]')
  .fill(process.env.E2E_ADMIN_EMAIL ?? "qa@turno.local");
await page
  .locator('input[type="password"]')
  .fill(process.env.E2E_ADMIN_PASSWORD ?? "Sentinel-E2E-Admin-2026!");
await page.getByRole("button", { name: /Entrar|Sign in/ }).click();
await page.waitForFunction(
  () =>
    location.pathname === "/" || location.pathname.startsWith("/onboarding"),
  null,
  { timeout: 60_000 },
);
await signIn.request.post(`${base}/api/me/onboarding`, {
  data: { completed: true },
});
const storage = await signIn.storageState();

// ---- the phones, through the server -----------------------------------------
const api = signIn.request;
const json = { "content-type": "application/json" };
const CALL = { timeout: 5_000 } as const;
const BRIDGE_SECRET = "dev-302-bridge-secret";
// The device route belongs to the bridge and takes the person from the header; without it the row
// lands under another user and the admin's list stays empty while every call answers 2xx.
const me = await (await api.get(`${base}/api/me`)).json();
const personId = (me as { user?: { id?: string } }).user?.id ?? "";
if (!personId) throw new Error("/api/me gave no user id");

/** Every seeding call is checked: a 403 or a 422 must stop the run, not become a picture. */
async function must(
  what: string,
  response: { status(): number; text(): Promise<string> },
  ...allowed: number[]
) {
  const status = response.status();
  if (!allowed.includes(status))
    throw new Error(
      `${what}: ${status} ${(await response.text()).slice(0, 160)}`,
    );
  return response;
}

// The bridge's endpoint has to exist before a device can be registered: the device route is the
// bridge's, and it is the endpoint's secret that authorises it.
const endpoint = await api.post(`${base}/api/remote/endpoint`, {
  headers: json,
  data: {
    secretHash: createHash("sha256").update(BRIDGE_SECRET).digest("hex"),
  },
});
await must("registrar endpoint", endpoint, 201, 200, 409);

async function listCount(): Promise<number> {
  const listed = await api.get(`${base}/api/computers/phones`, CALL);
  if (!listed.ok()) return -1;
  const body = (await listed.json()) as { devices?: unknown[] };
  return body.devices?.length ?? 0;
}

async function clearDevices() {
  const listed = await api.get(`${base}/api/remote/devices`, CALL);
  if (!listed.ok()) return;
  const body = (await listed.json()) as { devices?: { id: string }[] };
  for (const device of body.devices ?? [])
    await api.post(`${base}/api/remote/devices/${device.id}/revoke`, CALL);
}

async function create(device: {
  id: string;
  name: string;
  system: string;
  /** Which key this registration carries; a second, different key makes the device `keyChanged`. */
  key?: string;
}): Promise<string> {
  const response = await api.post(`${base}/api/remote/devices`, {
    ...CALL,
    headers: { ...json, "x-turno-person": personId },
    data: {
      id: device.id,
      name: device.name,
      system: device.system,
      // The route validates a SHA-256 hex digest, not an opaque test string.
      publicKeyThumbprint: createHash("sha256")
        .update(device.key ?? device.id)
        .digest("hex"),
    },
  });
  await must(`registrar ${device.id}`, response, 201, 200);
  const body = (await response.json().catch(() => undefined)) as
    | { device?: { id?: string } }
    | undefined;
  // The id the server answered with is the one approve will look for.
  return body?.device?.id ?? device.id;
}

async function seedApproved(tag: string) {
  await clearDevices();
  const ids: string[] = [];
  for (const device of DEVICES)
    ids.push(
      await create({
        ...device,
        id: `${device.id}-${tag}-${runId}`,
      }),
    );
  await must(
    "aprovar",
    await api.post(`${base}/api/remote/devices/${ids[0]}/approve`, CALL),
    200,
  );
  await must(
    "aprovar",
    await api.post(`${base}/api/remote/devices/${ids[1]}/approve`, CALL),
    200,
  );
  await must(
    "aprovar",
    await api.post(`${base}/api/remote/devices/${ids[2]}/approve`, CALL),
    200,
  );
  await must(
    "pausar",
    await api.post(`${base}/api/remote/devices/${ids[2]}/pause`, CALL),
    200,
  );
  // The one line that says whether a picture is worth taking.
  console.log(
    `lista depois de semear (${tag}): ${await listCount()} aparelho(s)`,
  );
}

let taken = 0;
let failed = 0;

for (const scenario of scenarios) {
  // The setup is per state, and only the state's own routes are used.
  if (scenario === "vazio") await clearDevices();
  if (scenario === "aparelhos" || scenario === "firewall")
    await seedApproved(scenario);
  if (scenario === "pendente") {
    await seedApproved(scenario);
    // Created and photographed at once: the server stops honouring it after ten minutes.
    await create({
      id: "seed-waiting",
      name: "iPhone de Ana",
      system: "iOS 19",
    });
  }
  if (scenario === "chave-nova") {
    await clearDevices();
    const id = `seed-key-changed-${runId}`;
    // A known, approved phone comes back with another key: the server puts it back to pending and
    // marks `keyChanged`, which is the state the screen must say clearly.
    await create({ id, name: "iPhone de Ana", system: "iOS 19", key: "old" });
    await must(
      "aprovar a chave antiga",
      await api.post(`${base}/api/remote/devices/${id}/approve`, CALL),
      200,
    );
    await create({ id, name: "iPhone de Ana", system: "iOS 19", key: "new" });
    console.log(
      `chave-nova: ${await listCount()} aparelho(s) na lista; pendente com keyChanged`,
    );
  }
  if (scenario === "desligado") {
    await seedApproved(scenario);
    await api.delete(`${base}/api/computers/phones/remote`, CALL);
  }

  for (const size of sizes) {
    for (const theme of themes) {
      for (const language of languages) {
        const context: BrowserContext = await browser.newContext({
          viewport: { width: size.width, height: size.height },
          colorScheme: theme === "escuro" ? "dark" : "light",
          locale: language.value,
          storageState: storage,
          ...(scenario === "firewall"
            ? {
                userAgent:
                  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36",
              }
            : {}),
        });
        await context.addInitScript(
          ([value, state]) => {
            localStorage.setItem("openbot.locale", value as string);
            // The desktop shell, emulated only here: without it the supervisor cannot be asked and
            // the switch would read Unavailable in every picture. This is the test's stand-in, not
            // the product pretending.
            (
              window as unknown as { __TAURI_INTERNALS__: unknown }
            ).__TAURI_INTERNALS__ = {
              transformCallback: () => 0,
              invoke: (command: string) =>
                Promise.resolve(
                  String(command).endsWith("connector_status")
                    ? { state: state as string }
                    : undefined,
                ),
            };
          },
          [language.value, scenario === "desligado" ? "off" : "direct"],
        );
        const view = await context.newPage();
        const errors: string[] = [];
        view.on("pageerror", (error) => errors.push(error.message));
        // What the page itself gets from the route the list reads: the number the picture depends on.
        view.on("response", async (response) => {
          if (
            new URL(response.url()).pathname.endsWith("/api/computers/phones")
          )
            console.log(
              `  ${scenario}: a página recebeu ${response.status()} de /api/computers/phones`,
            );
        });
        await view.goto(`${base}/settings/phone`, {
          waitUntil: "domcontentloaded",
        });
        await view.waitForTimeout(1_200);
        const file = `${scenario}--${size.label}--${theme}--${language.label}.png`;
        await view.screenshot({ path: join(out, file), fullPage: true });
        if (errors.length > 0) {
          failed += 1;
          console.error(`PAGEERROR ${file}: ${errors[0]}`);
        }
        taken += 1;
        await context.close();
      }
    }
  }

  if (scenario === "pendente")
    await api.post(
      `${base}/api/remote/devices/seed-waiting-${runId}/revoke`,
      CALL,
    );
  if (scenario === "desligado") {
    // Back on for the next run: the switch has no route to turn on without the authenticator, so
    // the stack is disposable and this is the last scenario anyway.
  }
}

await clearDevices();
await browser.close();
console.log(
  `${taken} pictures in ${out}${failed ? `, ${failed} with a page error` : ""}`,
);
