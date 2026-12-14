import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { SkillRevisedPart } from "@openbot/shared/skill-revised";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SkillRevisionRow } from "@/components/channels/skill-revision-row";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * SKILL-AUTO, the line itself: what it says, that the name links to the skill, that the two actions
 * are reachable, that the comparison opens from the server's saved texts, and that Undo sends the
 * version and shows the server's refusal in its own words.
 */

const V4 = "a".repeat(64);
const V3 = "b".repeat(64);

const revision = (patch: Partial<SkillRevisedPart> = {}): SkillRevisedPart => ({
  type: "skill_revised",
  slug: "ciclo-de-entrega",
  title: "Ciclo de entrega",
  version: V4,
  previousVersion: V3,
  at: "2026-11-14T12:09:00.000Z",
  ...patch,
});

const originalFetch = globalThis.fetch;
/** What the server answers for the revision route, and for the undo. */
let undoStatus = 200;
let undoBody: unknown = {
  ok: true,
  slug: "ciclo-de-entrega",
  previousVersion: V3,
};
let undoCalls: { path: string; body: unknown }[] = [];

/*
 * A CLIENT OF ITS OWN. The app's shared client is a module-level singleton: what one file leaves in
 * it, the next file in the process starts from.
 */
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("pt-BR");
});
afterEach(() => {
  cleanup();
  // The dialog's portal mounts into `document.body`, outside what `cleanup` unmounts.
  document.body.innerHTML = "";
  queryClient.clear();
  globalThis.fetch = originalFetch;
  undoStatus = 200;
  undoBody = { ok: true, slug: "ciclo-de-entrega", previousVersion: V3 };
  undoCalls = [];
});
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function serve() {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://x");
      if (url.pathname === "/api/plugins" && !init?.method)
        return Response.json({
          servers: [],
          catalogue: [],
          skills: [
            {
              id: "s1",
              slug: "ciclo-de-entrega",
              title: "Ciclo de entrega",
              summary: "",
              instructions: "",
              origin: "created",
              ownerUserId: "me",
              installedBy: null,
              grantedTo: [],
              tools: [],
            },
          ],
        });
      if (url.pathname.includes("/revisions/"))
        return Response.json({
          slug: "ciclo-de-entrega",
          version: V4,
          previousVersion: V3,
          previous: {
            title: "Ciclo de entrega",
            summary: "",
            instructions: "1. Confira a lista.\n2. Publique.",
          },
          current: {
            title: "Ciclo de entrega",
            summary: "",
            instructions: "1. Confira a lista.\n2. Publique e avise o canal.",
          },
        });
      if (url.pathname.endsWith("/undo")) {
        undoCalls.push({
          path: url.pathname,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return Response.json(undoBody, { status: undoStatus });
      }
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
}

function draw(line = revision()) {
  const root = createRootRoute();
  const board = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <SkillRevisionRow revision={line} />,
  });
  const skills = createRoute({
    getParentRoute: () => root,
    path: "/capabilities/skills",
    component: () => <p>Habilidades</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([board, skills]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

test("a linha diz o que foi revisado, quando, e liga para a habilidade", async () => {
  serve();
  const view = draw();
  const line = await view.findByTestId("skill-revised-ciclo-de-entrega");
  expect(line.textContent).toContain("Habilidade revisada");
  expect(line.textContent).toContain("Ciclo de entrega");
  expect(line.textContent).toMatch(/\d{2}:\d{2}/);
  const link = view.getByRole("link", { name: "Ciclo de entrega" });
  expect(link.getAttribute("href")).toBe(
    "/capabilities/skills?install=ciclo-de-entrega",
  );
});

test("as duas ações estão na linha, e a comparação abre com os textos do servidor", async () => {
  serve();
  const view = draw();
  await view.findByTestId("skill-revised-ciclo-de-entrega");
  const see = view.getByRole("button", { name: "Ver o que mudou" });
  expect(view.getByRole("button", { name: "Desfazer" })).toBeTruthy();
  await userEvent.setup({ document }).click(see);
  await waitFor(() =>
    expect(view.getByText("O que mudou em Ciclo de entrega")).toBeTruthy(),
  );
  await view.findByText("2. Publique e avise o canal.");
  expect(view.getByText("2. Publique.")).toBeTruthy();
});

test("desfazer manda a versão e a linha passa a dizer que foi desfeita", async () => {
  serve();
  const view = draw();
  await view.findByTestId("skill-revised-ciclo-de-entrega");
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: "Desfazer" }));
  await waitFor(() => expect(undoCalls).toHaveLength(1));
  expect(undoCalls[0]?.path).toBe("/api/plugins/skills/ciclo-de-entrega/undo");
  expect(undoCalls[0]?.body).toEqual({ version: V4 });
  expect(await view.findByText("Desfeita")).toBeTruthy();
});

test("a recusa do servidor aparece nas palavras dele, e a linha continua desfazível", async () => {
  serve();
  undoStatus = 409;
  undoBody = {
    error:
      "A habilidade mudou depois desta revisão. Desfazer descartaria a mudança mais nova.",
  };
  const view = draw();
  await view.findByTestId("skill-revised-ciclo-de-entrega");
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: "Desfazer" }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain("mudou depois desta revisão");
  // Not undone: the action is still there for the person to try again or read the change.
  expect(view.getByRole("button", { name: "Desfazer" })).toBeTruthy();
});

test("uma revisão que criou a habilidade não oferece desfazer", async () => {
  serve();
  const view = draw(revision({ previousVersion: null }));
  await view.findByTestId("skill-revised-ciclo-de-entrega");
  const undo = view.getByRole("button", { name: "Desfazer" });
  expect(undo.hasAttribute("disabled")).toBe(true);
});
