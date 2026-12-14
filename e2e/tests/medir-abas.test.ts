/**
 * #402 — measure what each tab asks the API for, on the mounted app.
 *
 * Visits every tab in turn and records each `/api` answer: normalised route, status, the
 * `Server-Timing` the server attached and the time the browser waited. The result is the table a
 * person can act on — which tab is slow, at which route, and whether one tab asks the same route
 * repeatedly.
 *
 * Run: E2E_ONLY=medir-abas bun e2e/run.ts
 * Env: MEDIR_OUT (default: /tmp/medir-abas-<pid>.json)
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
  type Response,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const OUT =
  process.env.MEDIR_OUT ?? join("/tmp", `medir-abas-${process.pid}.json`);

export type Sample = {
  route: string;
  method: string;
  status: number;
  /** The server's own duration from `Server-Timing`, or null when the answer carried none. */
  serverMs: number | null;
  /** Browser-side wait, from the request starting to its response arriving. */
  wallMs: number;
};

/** `/api/agents/bot_abc` is one route, so the numbers add up across ids. */
export function routeOf(url: string): string {
  const path = new URL(url).pathname.replace(/\/+$/, "") || "/";
  return path
    .split("/")
    .map((segment) => {
      if (!segment) return segment;
      if (/^\d+$/.test(segment)) return ":id";
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(segment)) return ":id";
      const prefixed = /^([a-z]+)_[A-Za-z0-9_-]+$/.exec(segment);
      return prefixed ? `${prefixed[1]}_:id` : segment;
    })
    .join("/");
}

/** `app;dur=12` (ours) out of a `Server-Timing` header, or null. */
export function serverMsOf(header: string | null): number | null {
  if (!header) return null;
  const match = /app;dur=([\d.]+)/.exec(header);
  return match?.[1] ? Number(match[1]) : null;
}

const TABS: { name: string; path: string }[] = [
  { name: "Início", path: "/" },
  { name: "Tarefas", path: "/tasks/board" },
  { name: "Rotinas", path: "/routines" },
  { name: "Calendário", path: "/calendar" },
  { name: "Biblioteca", path: "/library" },
  { name: "Conexões", path: "/connections" },
  { name: "Agentes", path: "/agents" },
  { name: "Configurações", path: "/settings" },
  { name: "Conhecimento", path: "/knowledge/memory" },
];

/** Collects every `/api` answer while a visit runs. */
function collect(page: Page): {
  samples: Sample[];
  stop: () => Promise<void>;
} {
  const samples: Sample[] = [];
  const startedAt = new Map<string, number>();

  const key = (request: { url: () => string; method: () => string }) =>
    `${request.method()} ${request.url()}`;

  const onRequest = (request: { url: () => string; method: () => string }) => {
    if (request.url().includes("/api/"))
      startedAt.set(key(request), performance.now());
  };
  const onResponse = (response: Response) => {
    if (!response.url().includes("/api/")) return;
    const request = response.request();
    const began = startedAt.get(key(request)) ?? performance.now();
    void response
      .headerValue("server-timing")
      .then((header) =>
        samples.push({
          route: routeOf(response.url()),
          method: request.method(),
          status: response.status(),
          serverMs: serverMsOf(header),
          wallMs: Math.round(performance.now() - began),
        }),
      )
      .catch(() => undefined);
  };

  page.on("request", onRequest);
  page.on("response", onResponse);
  return {
    samples,
    stop: async () => {
      page.off("request", onRequest);
      page.off("response", onResponse);
      // Let the pending headerValue promises land before the tab is read.
      await page.waitForTimeout(150);
    },
  };
}

async function main(): Promise<void> {
  const browser: Browser = await chromium.launch({ headless: true });
  const context: BrowserContext = await browser.newContext({
    baseURL: BASE,
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);

  const byTab: Record<string, Sample[]> = {};
  for (const tab of TABS) {
    const { samples, stop } = collect(page);
    const began = performance.now();
    await page.goto(`${BASE}${tab.path}`, { waitUntil: "domcontentloaded" });
    // A tab that polls never reaches `networkidle`: a fixed window measures what it actually asks.
    await page.waitForTimeout(2500);
    const wall = Math.round(performance.now() - began);
    await stop();
    byTab[tab.name] = samples;
    console.log(`${tab.name}: ${samples.length} pedidos /api em ${wall} ms`);
  }

  writeFileSync(
    OUT,
    JSON.stringify(
      { base: BASE, at: new Date().toISOString(), tabs: byTab },
      null,
      2,
    ),
  );
  console.log(`medido em ${OUT}`);
  await context.close();
  await browser.close();
}

if (import.meta.main) await main();
