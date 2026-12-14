import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { WhatIfResult } from "@openbot/shared/what-if";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AuditPage } from "@/components/manage/audit-page";
import { WhatIfResultView } from "@/components/what-if/what-if-result";
import i18n from "@/i18n";
import { whatIfText } from "@/lib/what-if/text";
import { settleReactWork } from "./settle-react-work";
import answers from "./what-if.fixture.json";

/**
 * "Why did this happen?" in Portuguese (#175).
 *
 * The server sends each sentence as a template and its values, and the screen says it with `t()`.
 * What a person wrote (a rule's name, a host, an email address) goes in exactly as written; every
 * other word is translated. These tests read the dialog the way the person does, in pt-BR, and look
 * for English.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => cleanup());

const originalFetch = globalThis.fetch;
afterAll(async () => {
  globalThis.fetch = originalFetch;
  await i18n.changeLanguage("en");
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

/** English phrases the server's sentences are made of, none of which may reach a Portuguese screen. */
const ENGLISH = [
  "Refused",
  "refuses",
  "allows it",
  "has been given",
  "is on the approved list",
  "is on for",
  "are on for",
  "is off for",
  "No rule asks",
  "No network allowlist",
  "can be opened",
  "Every control",
  "asks the person first",
  "Built in",
  "the Bot",
  "Not checked",
  "Whether what it sends",
  "What the person already answered",
  "Boundaries decide",
  "Network allowlist",
  "Approvals",
  "Permissions",
];

/** The rows link to the Admin pages, so they are drawn inside a router. */
function view(result: WhatIfResult) {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <WhatIfResultView result={result} />,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(<RouterProvider router={router} />);
}

test("the Audit dialog reads in Portuguese, and the rule's name stays as the person wrote it", async () => {
  await i18n.changeLanguage("pt-BR");
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://127.0.0.1").pathname;
      if (path === "/api/admin/audit-events")
        return Response.json({ events: [answers.event] });
      if (path === `/api/admin/what-if/explain/${answers.event.id}`)
        return Response.json(answers.explained);
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: () => {} },
  );
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <AuditPage ask /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const page = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  await user.click(await page.findByRole("button", { name: "Por quê?" }));
  const dialog = await page.findByRole("dialog");
  await waitFor(() =>
    expect(dialog.querySelector("[data-why-recorded]")).not.toBeNull(),
  );
  const text = dialog.textContent ?? "";
  expect(dialog.querySelector("[data-why-recorded]")?.textContent).toContain(
    'Recusado pelo limite "No email when nobody is watching".',
  );
  // The tool's name now goes through the catalogue too ("Enviar e-mail", #207/6c5c11118); the
  // sentence around it, and the Bot and app names, are said in Portuguese.
  expect(text).toContain('O agente Sales recebeu "Enviar e-mail" em Gmail.');
  for (const english of ENGLISH) expect(text).not.toContain(english);
  // The name the person gave the rule is theirs, so it stays in English where they wrote it so.
  expect(text).toContain("No email when nobody is watching");
});

test("the sentences from the issue are said in Portuguese, and only the names stay", async () => {
  await i18n.changeLanguage("pt-BR");
  const result: WhatIfResult = {
    outcome: "refused",
    decidedBy: "boundaries",
    headline: { t: "Refused. Boundaries decide it." },
    layers: [
      {
        id: "capabilities",
        title: "Permissions",
        verdict: "allows",
        summary: {
          t: "{{permissions}} are on for {{who}}.",
          v: {
            permissions: {
              t: "{{a}} and {{b}}",
              v: {
                a: { t: '"{{name}}"', v: { name: { t: "Use agents" } } },
                b: { t: '"{{name}}"', v: { name: { t: "Cloud browser use" } } },
              },
            },
            who: "person@example.test",
          },
        },
        page: "/admin/permissions",
        decides: false,
        unreached: false,
      },
      {
        id: "network",
        title: "Network allowlist",
        verdict: "allows",
        summary: {
          t: "No network allowlist applies here, so {{host}} can be opened.",
          v: { host: "www.facebook.com" },
        },
        page: "/admin/computers",
        decides: false,
        unreached: false,
      },
      {
        id: "boundaries",
        title: "Boundaries",
        verdict: "refuses",
        summary: {
          t: "{{rule}} refuses it.",
          v: {
            rule: {
              t: 'The rule "{{name}}"',
              v: { name: "Bots may not visit social media sites" },
            },
          },
        },
        basis: "Bots may not visit social media sites",
        page: "/admin/boundaries",
        decides: true,
        unreached: false,
      },
    ],
    notApplicable: ["App grants", "App allowlist"],
    notChecked: [
      { t: "What the person already answered in that conversation." },
    ],
  };
  const page = view(result);
  await page.findByText(/Nenhuma lista de rede permitida/);
  const text = page.container.textContent ?? "";
  expect(text).toContain(
    'As permissões "Usar agentes" e "Uso do navegador na nuvem" estão ligadas para person@example.test.',
  );
  expect(text).toContain(
    "Nenhuma lista de rede permitida vale aqui, então www.facebook.com pode ser aberto.",
  );
  expect(text).toContain(
    'A regra "Bots may not visit social media sites" recusa.',
  );
  for (const english of ENGLISH) expect(text).not.toContain(english);
});

test("a name that looks like a hole, or like the product's, is shown as written", async () => {
  await i18n.changeLanguage("pt-BR");
  expect(
    whatIfText({
      t: "{{host}} is allowed by the network allowlist for the group {{group}}.",
      v: { host: "{{group}}.example", group: "{{host}}" },
    }),
  ).toBe(
    "{{group}}.example é permitido pela lista de rede permitida do grupo {{host}}.",
  );
  expect(
    whatIfText({
      t: 'Refused by the boundary "{{name}}".',
      v: { name: "Turno $& OpenBot" },
    }),
  ).toBe('Recusado pelo limite "Turno $& OpenBot".');
});

test("a sentence nobody has translated reads in English, never blank", async () => {
  await i18n.changeLanguage("pt-BR");
  expect(
    whatIfText({
      t: "A sentence the catalogue lacks for {{x}}.",
      v: { x: "y" },
    }),
  ).toBe("A sentence the catalogue lacks for y.");
});

/**
 * Every template the server can send has its Portuguese in the catalogue. Static, as the Admin
 * routes' catalogue test is: a missing key shows English in the browser, and only for the rule or
 * the state that needs it, which no rendered fixture reaches.
 */
test("every template the server sends is in the pt-BR catalogue", () => {
  const catalogue = JSON.parse(
    readFileSync(
      join(import.meta.dir, "../src/i18n/locales/pt-BR.json"),
      "utf8",
    ),
  ) as Record<string, string>;
  // The headline is for other readers of the API: the screen builds its own from the control that decides.
  const NOT_ON_SCREEN = new Set([
    "{{outcome}}. {{control}} decide it.",
    "{{outcome}}. {{control}} decides it.",
    "Allowed. A boundary in trial mode would refuse it, and records that.",
    "Allowed. Every control lets it through.",
  ]);
  const missing: string[] = [];
  let found = 0;
  for (const file of ["what-if-check.ts", "what-if.ts"]) {
    const source = readFileSync(
      join(import.meta.dir, "../../server/src", file),
      "utf8",
    );
    for (const match of source.matchAll(
      /\bsay\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g,
    )) {
      const template = (match[1] as string)
        .slice(1, -1)
        .replace(/\\(["'])/g, "$1");
      if (template === "" || NOT_ON_SCREEN.has(template)) continue;
      found += 1;
      if (!(template in catalogue)) missing.push(template);
    }
  }
  expect(found).toBeGreaterThan(100);
  expect(missing).toEqual([]);
});
