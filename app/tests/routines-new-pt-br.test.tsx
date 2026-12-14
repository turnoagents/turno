import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { NewRoutinePage } from "@/components/routines/new-routine-page";
import i18n from "@/i18n";
import { scheduleSentence } from "@/lib/routines/form";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/** New routine in Portuguese: the labels, the picker's sentence, and the day names. */

/** The real one, so the stub does not answer the next file's reads. */
const originalFetch = global.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(async () => {
  await i18n.changeLanguage("pt-BR");
  queryClient.clear();
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const path = String(input);
      if (path === "/api/agents")
        return Response.json({
          agents: [
            {
              id: "assistente",
              name: "Assistente",
              avatarSeed: "assistente",
              avatarImageUrl: "/api/agents/assistente/avatar",
            },
          ],
        });
      if (path.startsWith("/api/channels"))
        return Response.json({ channels: [], nextCursor: null });
      return Response.json({});
    },
    { preconnect: global.fetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  global.fetch = originalFetch;
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("the schedule is read back in Portuguese, with the day names", async () => {
  expect(
    scheduleSentence({
      repeat: "weekdays",
      time: "09:00",
      weekday: "1",
      monthDay: "1",
    }),
  ).toBe("Todo dia útil às 09:00");
  expect(
    scheduleSentence({
      repeat: "weekly",
      time: "14:30",
      weekday: "1",
      monthDay: "1",
    }),
  ).toBe("Toda segunda-feira às 14:30");
});

test("New routine draws its fields in Portuguese", async () => {
  const root = createRootRoute({
    component: () => <NewRoutinePage />,
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/routines/new"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  expect(
    await view.findByRole("heading", { name: "Nova rotina" }),
  ).toBeTruthy();
  expect(view.getByText("O que fazer")).toBeTruthy();
  expect(view.getByText("Quando")).toBeTruthy();
  // #697: the form now chooses between the agent's main conversation and a new one each time.
  expect(view.getByText("Onde ele publica")).toBeTruthy();

  expect(
    view.getByRole("radio", { name: /Conversa principal de Assistente/ }),
  ).toBeTruthy();
  expect(view.getByText("Nome")).toBeTruthy();
  expect(view.getByText("Criar rotina")).toBeTruthy();
});

test("the agent picker draws the agent's own photo", async () => {
  const root = createRootRoute({
    component: () => <NewRoutinePage />,
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/routines/new"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findByRole("heading", { name: "Nova rotina" });
  fireEvent.click(view.container.querySelector("#agentId") as HTMLElement);
  const image = await waitFor(() => {
    const found = document.querySelector('[role="option"] img');
    if (!found) throw new Error("no photo in the picker");
    return found;
  });
  expect(image.getAttribute("src")).toBe("/api/agents/assistente/avatar");
});
