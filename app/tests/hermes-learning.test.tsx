import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  HermesLearningPage,
  LearnedSkills,
} from "@/components/learning/hermes-learning";
import { HermesMemories } from "@/components/learning/hermes-memories";
import {
  deploymentCapabilitiesQueryOptions,
  offersHermesLearning,
} from "@/lib/deployment/queries";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());
const originalFetch = global.fetch;
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
});

type Call = { method: string; path: string; body?: unknown };

/** Answers the Bot list and the Hermes routes; every write is recorded for the assertions. */
function stubApi(state: {
  agents?: { id: string; name: string }[];
  suggestions: unknown[];
  memories?: unknown[];
  approveStatus?: number;
}) {
  const calls: Call[] = [];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (method !== "GET") calls.push({ method, path, body });
      if (path.startsWith("/api/agents") || path.endsWith("/api/agents"))
        return Response.json({
          agents: state.agents ?? [{ id: "bot-1", name: "Ana" }],
        });
      if (path.endsWith("/skills/suggestions"))
        return Response.json({ suggestions: state.suggestions });
      if (path.endsWith("/skills/approve")) {
        if (state.approveStatus)
          return Response.json(
            { error: "The skill changed since it was shown." },
            { status: state.approveStatus },
          );
        return Response.json({ approved: body.key });
      }
      if (path.endsWith("/skills/reject"))
        return Response.json({ rejected: body.key });
      if (path.endsWith("/memories"))
        return Response.json({ memories: state.memories ?? [] });
      if (path.endsWith("/memories/edit"))
        return Response.json({ memory: { id: body.id, text: body.text } });
      if (path.endsWith("/memories/delete"))
        return Response.json({ deleted: body.id });
      return Response.json({ error: "unexpected" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  return calls;
}

function renderWith(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

const suggestion = {
  key: "vendas/resumo-semanal",
  hash: "h1",
  body: "<img src=x onerror=alert(1)> 1. Juntar as vendas da semana",
};

describe("learned skills", () => {
  test("a suggestion shows its name and steps as text, never as HTML", async () => {
    stubApi({ suggestions: [suggestion] });
    const view = renderWith(<LearnedSkills agentId="bot-1" />);
    expect(await view.findByText("resumo-semanal")).toBeTruthy();
    expect(view.container.querySelector("img")).toBeNull();
    expect(view.getByText(/<img src=x/)).toBeTruthy();
  });

  test("approve sends the key and the hash that was shown, then the list is refreshed", async () => {
    let pending = [suggestion];
    const calls: Call[] = [];
    global.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const method = init?.method ?? "GET";
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        if (method !== "GET") calls.push({ method, path, body });
        if (path.endsWith("/skills/suggestions"))
          return Response.json({ suggestions: pending });
        if (path.endsWith("/skills/approve")) {
          pending = [];
          return Response.json({ approved: body.key });
        }
        return Response.json({ error: "unexpected" }, { status: 404 });
      },
      { preconnect: originalFetch.preconnect },
    );
    const view = renderWith(<LearnedSkills agentId="bot-1" />);
    fireEvent.click(await view.findByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(
        view.getByText(
          "Nothing learned yet. It suggests skills after tasks with several steps.",
        ),
      ).toBeTruthy(),
    );
    expect(calls).toEqual([
      {
        method: "POST",
        path: "/api/learning/hermes/bot-1/skills/approve",
        body: { key: "vendas/resumo-semanal", hash: "h1" },
      },
    ]);
  });

  test("a changed skill is refused with the review message", async () => {
    stubApi({ suggestions: [suggestion], approveStatus: 400 });
    const view = renderWith(<LearnedSkills agentId="bot-1" />);
    fireEvent.click(await view.findByRole("button", { name: "Approve" }));
    expect(
      await view.findByText("The skill changed. Review it again."),
    ).toBeTruthy();
  });

  test("reject sends the key only", async () => {
    const calls = stubApi({ suggestions: [suggestion] });
    const view = renderWith(<LearnedSkills agentId="bot-1" />);
    fireEvent.click(await view.findByRole("button", { name: "Reject" }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0]).toEqual({
      method: "POST",
      path: "/api/learning/hermes/bot-1/skills/reject",
      body: { key: "vendas/resumo-semanal" },
    });
  });
});

describe("Hermes memories", () => {
  const memories = [
    { id: "USER.md#0", file: "USER.md", text: "Prefere respostas curtas" },
    { id: "MEMORY.md#0", file: "MEMORY.md", text: "Projeto Lira usa Postgres" },
  ];

  test("memories are grouped by what they are about", async () => {
    stubApi({ suggestions: [], memories });
    const view = renderWith(<HermesMemories />);
    expect(await view.findByText("About you")).toBeTruthy();
    expect(view.getByText("About the work")).toBeTruthy();
    expect(view.getByText("Prefere respostas curtas")).toBeTruthy();
  });

  test("save sends the memory id and the text in the editor", async () => {
    const calls = stubApi({ suggestions: [], memories });
    const view = renderWith(<HermesMemories />);
    fireEvent.click((await view.findAllByRole("button", { name: "Edit" }))[0]!);
    expect(
      (view.getByLabelText("Memory text") as HTMLTextAreaElement).value,
    ).toBe("Prefere respostas curtas");
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0]).toEqual({
      method: "POST",
      path: "/api/learning/hermes/bot-1/memories/edit",
      body: { id: "USER.md#0", text: "Prefere respostas curtas" },
    });
  });

  test("delete asks first, then removes the memory", async () => {
    const calls = stubApi({ suggestions: [], memories });
    const view = renderWith(<HermesMemories />);
    fireEvent.click(
      (await view.findAllByRole("button", { name: "Delete" }))[1]!,
    );
    expect(await view.findByText("Delete this memory?")).toBeTruthy();
    expect(calls.length).toBe(0);
    fireEvent.click(view.getAllByRole("button", { name: "Delete" }).at(-1)!);
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0]).toEqual({
      method: "POST",
      path: "/api/learning/hermes/bot-1/memories/delete",
      body: { id: "MEMORY.md#0" },
    });
  });
});

describe("gating", () => {
  test("the capabilities read keeps the learning answer", async () => {
    global.fetch = Object.assign(
      async () =>
        Response.json({
          intelligence: false,
          edition: "team",
          learning: "hermes",
        }),
      { preconnect: originalFetch.preconnect },
    );
    const caps = await new QueryClient().fetchQuery(
      deploymentCapabilitiesQueryOptions(),
    );
    expect(caps.learning).toBe("hermes");
    expect(offersHermesLearning(caps)).toBe(true);
  });

  test("only the hermes answer turns the Hermes screens on", () => {
    expect(offersHermesLearning({ learning: "hermes" })).toBe(true);
    expect(offersHermesLearning({ learning: "off" })).toBe(false);
    expect(offersHermesLearning(undefined)).toBe(false);
    expect(offersHermesLearning({})).toBe(false);
  });

  test("the settings page draws the agents' suggestions under their names", async () => {
    stubApi({ suggestions: [suggestion] });
    const view = renderWith(<HermesLearningPage />);
    expect(await view.findByText("Ana")).toBeTruthy();
    expect(await view.findByText("resumo-semanal")).toBeTruthy();
  });
});
