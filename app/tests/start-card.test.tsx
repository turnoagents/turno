import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { StartCard } from "@/components/start/start-card";
import { type StartFacts, startProgress } from "@/lib/start-steps";
import { settleReactWork } from "./settle-react-work";

/**
 * "Para os seus agentes começarem" (#262): which steps are done and which wait, in the three states
 * the CEO asked to see (nothing done, half, everything), with the plan step off and on. The pictures
 * and the real session data are the e2e's; this pins the rules and what the card draws from them.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const NOTHING: StartFacts = {
  planDone: false,
  agentsDone: false,
  aiDone: false,
  phoneDone: false,
};

test("with nothing done the card has three steps, none done, and the apps wait for the AI", () => {
  const progress = startProgress(NOTHING);
  expect(progress.steps.map((step) => step.id)).toEqual([
    "agents",
    "ai",
    "phone",
  ]);
  expect(progress.doneCount).toBe(0);
  expect(progress.total).toBe(3);
  expect(progress.complete).toBe(false);
  expect(progress.steps.find((step) => step.id === "phone")?.waitingFor).toBe(
    "ai",
  );
  // Nothing else waits: a person can start with any of the other three.
  expect(
    progress.steps.filter((step) => step.waitingFor).map((step) => step.id),
  ).toEqual(["phone"]);
});

test("half done: the AI unlocks the apps, and the optional phone does not hold completion", () => {
  const half = startProgress({ ...NOTHING, agentsDone: true, aiDone: true });
  expect(half.doneCount).toBe(2);
  expect(half.total).toBe(3);
  // The phone is optional (#503): agents + AI already make a working Home; PhoneCard follows.
  expect(half.complete).toBe(true);
  expect(half.steps.find((step) => step.id === "phone")?.optional).toBe(true);
  expect(half.steps.every((step) => step.waitingFor === undefined)).toBe(true);
  const all = startProgress({
    planDone: false,
    agentsDone: true,
    aiDone: true,
    phoneDone: true,
  });
  expect(all.complete).toBe(true);
  expect(all.doneCount).toBe(all.total);
});

test("without the AI the card is not complete, even with the phone done", () => {
  const progress = startProgress({ ...NOTHING, phoneDone: true });
  const phone = progress.steps.find((step) => step.id === "phone");
  expect(phone?.done).toBe(true);
  expect(phone?.waitingFor).toBeUndefined();
  expect(progress.complete).toBe(false);
});

test("when the plan step exists it comes first and the AI and apps wait for it", () => {
  const progress = startProgress(NOTHING, true);
  expect(progress.steps.map((step) => step.id)).toEqual([
    "plan",
    "agents",
    "ai",
    "phone",
  ]);
  expect(progress.total).toBe(4);
  expect(
    progress.steps.filter((step) => step.waitingFor).map((step) => step.id),
  ).toEqual(["ai", "phone"]);
  const withPlan = startProgress({ ...NOTHING, planDone: true }, true);
  expect(withPlan.steps.find((step) => step.id === "ai")?.waitingFor).toBe(
    undefined,
  );
  expect(withPlan.steps.find((step) => step.id === "phone")?.waitingFor).toBe(
    "ai",
  );
});

function drawn(facts: StartFacts) {
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        component: () => <StartCard progress={startProgress(facts)} />,
        getParentRoute: () => root,
        path: "/",
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the card says how far along it is, gives each open step a button, and dims a waiting one without one", async () => {
  const view = drawn(NOTHING);
  const card = await view.findByTestId("start-card");
  expect(
    card.querySelector('[data-testid="start-card-count"]')?.textContent,
  ).toMatch(/0.*3/);
  const rows = [...card.querySelectorAll<HTMLElement>("[data-step]")];
  expect(rows.map((row) => row.dataset.state)).toEqual([
    "open",
    "open",
    "waiting",
  ]);
  const buttonsIn = (row: HTMLElement) =>
    row.querySelectorAll("button, a").length;
  expect(buttonsIn(rows[0] as HTMLElement)).toBe(1);
  expect(buttonsIn(rows[2] as HTMLElement)).toBe(0);
  // The AI step names the services; each is drawn with its official mark (the e2e sees the images).
  expect(
    [...(rows[1]?.querySelectorAll("[data-brand]") ?? [])].map((mark) =>
      mark.getAttribute("data-brand"),
    ),
  ).toEqual(["claude", "openai", "gemini"]);
});

test("a done step shows its check and no button", async () => {
  const view = drawn({ ...NOTHING, agentsDone: true });
  const card = await view.findByTestId("start-card");
  const agents = card.querySelector<HTMLElement>('[data-step="agents"]');
  expect(agents?.dataset.state).toBe("done");
  expect(agents?.querySelectorAll("button, a").length).toBe(0);
  expect(
    card.querySelector('[data-testid="start-card-count"]')?.textContent,
  ).toMatch(/1.*3/);
});
