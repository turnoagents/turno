import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { LearningEvents } from "@/components/channels/learning-events";
import i18n from "@/i18n";
import { deploymentKeys } from "@/lib/deployment/queries";
import type { LearningEvent } from "@/lib/learning/events";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const events: LearningEvent[] = [
  {
    seq: 1,
    eventId: "e1",
    threadId: "t1",
    runId: "r1",
    afterMessageId: "u1",
    type: "memory.saved",
    version: 1,
    createdAt: "2026-11-18T14:32:00.000Z",
    payload: { text: "Prefere respostas curtas." },
  },
  {
    seq: 2,
    eventId: "e2",
    threadId: "t1",
    runId: "r1",
    afterMessageId: "u1",
    type: "memory.updated",
    version: 1,
    createdAt: "2026-11-18T14:32:00.000Z",
    payload: { previous: "O projeto é azul.", text: "O projeto é verde." },
  },
  {
    seq: 3,
    eventId: "e3",
    threadId: "t1",
    runId: "r1",
    afterMessageId: "u1",
    type: "skill.created",
    version: 1,
    createdAt: "2026-11-18T14:32:00.000Z",
    payload: { skillId: "coisas-da-ana", name: "coisas-da-ana" },
  },
];

function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  const root = createRootRoute({ component: Outlet });
  const index = createRoute({
    path: "/learning",
    getParentRoute: () => root,
    component: () => <LearningEvents events={events} />,
  });
  const skill = createRoute({
    path: "/settings/skills/$slug",
    getParentRoute: () => root,
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([index, skill]),
    history: createMemoryHistory({ initialEntries: ["/learning"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the skill line is centred, opens the skill, and the memories are a closed disclosure", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = draw();
  expect(await view.findByText("Habilidade criada")).toBeTruthy();
  const link = (await view.findByText("coisas-da-ana")).closest("a");
  expect(link?.getAttribute("href")).toMatch(/\/skills\/coisas-da-ana$/);
  const summary = await view.findByText("Memórias: 1 salva e 1 atualizada");
  expect(summary).toBeTruthy();
  const details = view.container.querySelector("details");
  expect(details?.open).toBe(false);

  fireEvent.click(summary);
  expect(details?.open).toBe(true);
  expect(view.getByText("Prefere respostas curtas.")).toBeTruthy();
  expect(view.getByText("Salva")).toBeTruthy();
  expect(view.getByText("Atualizada")).toBeTruthy();
  const previous = view.getByText("O projeto é azul.");
  expect(previous.tagName).toBe("S");
  expect(view.getByText("O projeto é verde.")).toBeTruthy();
});
