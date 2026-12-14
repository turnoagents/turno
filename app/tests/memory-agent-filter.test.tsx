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
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as React from "react";
import { MemoryList } from "@/components/memory/memories";
import { MemorySources } from "@/components/memory/memory-tab";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * #334: the memory screen is by agent. The selector counts what each agent formed, the choice
 * survives a return to the page, and the per-agent profile files use the same chooser.
 */

beforeAll(() => GlobalRegistrator.register());
beforeEach(async () => {
  await i18n.changeLanguage("en");
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  window.localStorage.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const ATLAS = { id: "atlas", name: "Atlas", avatarSeed: "seed-atlas" };
const PIXEL = { id: "pixel", name: "Pixel", avatarSeed: "seed-pixel" };
const IRIS = { id: "iris", name: "Iris", avatarSeed: "seed-iris" };

const memory = (id: string, content: string, agentId: string | null) => ({
  id,
  content,
  provenance: agentId ? "OpenBot memory" : "person",
  sourceId: null,
  enabled: true,
  reviewState: "confirmed",
  formedBy: agentId ? "bot" : "person",
  formedByAgentId: agentId,
  sourceApp: agentId ? "conversation" : null,
  sourceLink: null,
  observedAt: null,
  updatedAt: "2026-11-18T10:00:00.000Z",
});

function serving(
  memories: ReturnType<typeof memory>[],
  agents = [ATLAS, PIXEL],
) {
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.startsWith("/api/agents")) return Response.json({ agents });
    if (path.startsWith("/api/memory")) return Response.json({ memories });
    if (path.includes("/api/learning/hermes/"))
      return Response.json({
        memories: [
          {
            id: "USER.md#0",
            file: "USER.md",
            text: "Atlas keeps the profile fact.",
            hash: "h1",
            legacyId: null,
          },
        ],
      });
    return Response.json({});
  }) as unknown as typeof fetch;
}

function draw(node: React.ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>,
  );
}

const fourMemories = [
  memory("m-person", "Person memory", null),
  memory("m-atlas-1", "Atlas memory one", "atlas"),
  memory("m-atlas-2", "Atlas memory two", "atlas"),
  memory("m-pixel", "Pixel memory", "pixel"),
];

test("the selector counts each agent's memories and filters the list", async () => {
  serving(fourMemories);
  const view = draw(<MemoryList />);
  expect(await view.findByText("Person memory")).toBeTruthy();
  const user = userEvent.setup({ document });
  await user.click(
    within(view.getByTestId("memory-agent-filter")).getByRole("button"),
  );
  const menu = await view.findByRole("menu");
  expect(
    within(menu).getByRole("menuitem", { name: /All/ }).textContent,
  ).toContain("4");
  expect(
    within(menu).getByRole("menuitem", { name: /Atlas/ }).textContent,
  ).toContain("2");
  expect(
    within(menu).getByRole("menuitem", { name: /Pixel/ }).textContent,
  ).toContain("1");

  await user.click(within(menu).getByRole("menuitem", { name: /Atlas/ }));
  expect(await view.findByText("Atlas memory one")).toBeTruthy();
  expect(view.queryByText("Atlas memory two")).toBeTruthy();
  expect(view.queryByText("Pixel memory")).toBeNull();
  expect(view.queryByText("Person memory")).toBeNull();
  expect(
    within(view.getByTestId("memory-agent-filter")).getByRole("button")
      .textContent,
  ).toContain("Atlas");
});

test("an agent with no memories is not offered in the main filter", async () => {
  serving(fourMemories, [ATLAS, PIXEL, IRIS]);
  const view = draw(<MemoryList />);
  await view.findByText("Person memory");
  const user = userEvent.setup({ document });
  await user.click(
    within(view.getByTestId("memory-agent-filter")).getByRole("button"),
  );
  const menu = await view.findByRole("menu");
  expect(within(menu).getByRole("menuitem", { name: /Atlas/ })).toBeTruthy();
  expect(within(menu).queryByRole("menuitem", { name: /Iris/ })).toBeNull();
});

test("the chosen agent survives leaving and returning to the page", async () => {
  serving(fourMemories);
  const first = draw(<MemoryList />);
  const user = userEvent.setup({ document });
  await first.findByText("Person memory");
  await user.click(
    within(first.getByTestId("memory-agent-filter")).getByRole("button"),
  );
  await user.click(
    within(await first.findByRole("menu")).getByRole("menuitem", {
      name: /Pixel/,
    }),
  );
  expect(window.localStorage.getItem("openbot.memory.agent")).toBe("pixel");

  cleanup();
  const second = draw(<MemoryList />);
  expect(await second.findByText("Pixel memory")).toBeTruthy();
  expect(second.queryByText("Atlas memory one")).toBeNull();
  expect(
    within(second.getByTestId("memory-agent-filter")).getByRole("button")
      .textContent,
  ).toContain("Pixel");
});

test("a row carries the agent's face and name; a person's fact says You", async () => {
  serving(fourMemories);
  const view = draw(<MemoryList />);
  const person = await view.findByText("Person memory");
  const personRow = person.closest("[data-testid=memory-row]") as HTMLElement;
  expect(within(personRow).getByText(/You · Reviewed/)).toBeTruthy();

  const learned = await view.findByText("Atlas memory one");
  const learnedRow = learned.closest("[data-testid=memory-row]") as HTMLElement;
  expect(within(learnedRow).getByTestId("bot-turno-face")).toBeTruthy();
  expect(within(learnedRow).getByText(/Atlas · Learned/)).toBeTruthy();
});

test("the list opens on 30 rows and loads the rest in a batch", async () => {
  const many = Array.from({ length: 40 }, (_, index) =>
    memory(`m-${index}`, `Atlas fact ${index + 1}`, "atlas"),
  );
  serving(many);
  const view = draw(<MemoryList />);
  await view.findByText("Atlas fact 1");
  expect(view.getAllByTestId("memory-row")).toHaveLength(30);
  const user = userEvent.setup({ document });
  await user.click(view.getByTestId("memory-load-more"));
  expect(view.getAllByTestId("memory-row")).toHaveLength(40);
});

test("the agent profile files use the same chooser", async () => {
  serving(fourMemories);
  const view = draw(<MemorySources hermes memory />);
  expect(await view.findByText("Atlas keeps the profile fact.")).toBeTruthy();
  const picker = view.getByTestId("hermes-agent-filter");
  expect(within(picker).getByRole("button").textContent).toContain("Atlas");
});
