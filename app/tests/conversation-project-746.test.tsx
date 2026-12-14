import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConversationProject } from "@/components/channels/composer/conversation-project";
import i18n from "@/i18n";
import { channelKeys } from "@/lib/channels/queries";

/*
 * #746, Figma "Projeto na conversa" (quadros 4 e 5): a conversation with one Bot chooses the project
 * it works in from the message bar, and the chip unlinks it. The server already enforces who may
 * link what; these prove the screen sends the right request and shows the answer.
 */

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
  },
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/", width: 1440 });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(() => GlobalRegistrator.unregister());

const PROJECTS = [
  {
    id: "p1",
    name: "Clínica Bem-Estar",
    description: null,
    hasInstructions: true,
    fileCount: 6,
  },
  {
    id: "p2",
    name: "Ponte Norte",
    description: null,
    hasInstructions: false,
    fileCount: 0,
  },
];

type Call = { method: string; path: string; body: unknown };
function serve(start: object): Call[] {
  const calls: Call[] = [];
  // The server keeps what was linked: a refetch after the write reads it back.
  let channel = { ...start } as Record<string, unknown>;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost/");
      const method = init?.method ?? "GET";
      calls.push({
        method,
        path: url.pathname,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (url.pathname === "/api/channels/c1")
        return Response.json({ channel });
      if (url.pathname === "/api/channels/linkable-projects")
        return Response.json({ projects: PROJECTS });
      if (url.pathname === "/api/channels/c1/project") {
        const projectId =
          method === "PUT"
            ? (JSON.parse(String(init?.body)) as { projectId: string })
                .projectId
            : null;
        channel = { ...channel, projectId };
        return Response.json({ ok: true });
      }
      return Response.json({ projects: [] });
    },
    { preconnect: originalFetch.preconnect },
  );
  return calls;
}

const base = { id: "c1", agentIds: ["vega"], title: "Vega", projectId: null };

function view() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ConversationProject agentName="Vega" channelId="c1" />
    </QueryClientProvider>,
  );
}

test("a conversation with one Bot gets the folder, and choosing links the project", async () => {
  await i18n.changeLanguage("pt-BR");
  const calls = serve(base);
  const v = view();
  const folder = await v.findByRole("button", {
    name: "Projeto desta conversa",
  });
  fireEvent.click(folder);
  expect(
    await v.findByText(
      "Vega recebe as Instruções do projeto e a lista dos arquivos dele, não o conteúdo. Vale a partir da próxima mensagem.",
    ),
  ).toBeTruthy();
  fireEvent.click(await v.findByText("Clínica Bem-Estar"));
  await waitFor(() =>
    expect(calls.find((c) => c.method === "PUT")).toEqual({
      method: "PUT",
      path: "/api/channels/c1/project",
      body: { projectId: "p1" },
    }),
  );
  expect(await v.findByTestId("conversation-project-chip")).toBeTruthy();
  expect(
    (
      queryClient.getQueryData(channelKeys.detail("c1")) as {
        projectId: string;
      }
    ).projectId,
  ).toBe("p1");
});

test("the chip's x unlinks", async () => {
  await i18n.changeLanguage("en");
  const calls = serve({ ...base, projectId: "p2" });
  const v = view();
  const chip = await v.findByTestId("conversation-project-chip");
  expect(chip.textContent).toContain("Ponte Norte");
  fireEvent.click(v.getByTestId("conversation-project-unlink"));
  await waitFor(() =>
    expect(
      calls.some(
        (c) => c.method === "DELETE" && c.path === "/api/channels/c1/project",
      ),
    ).toBe(true),
  );
  expect(
    await v.findByRole("button", { name: "Project for this conversation" }),
  ).toBeTruthy();
});

test("search narrows the list", async () => {
  await i18n.changeLanguage("en");
  serve(base);
  const v = view();
  const user = userEvent.setup({ document: window.document });
  await user.click(
    await v.findByRole("button", { name: "Project for this conversation" }),
  );
  await user.type(await v.findByLabelText("Search project"), "ponte");
  await waitFor(() =>
    expect(v.getAllByTestId("conversation-project-option")).toHaveLength(1),
  );
  await user.clear(v.getByLabelText("Search project"));
  await user.type(v.getByLabelText("Search project"), "zzz");
  expect(await v.findByText("No project with that name.")).toBeTruthy();
});

test("a group, or a customer's channel, has no project", async () => {
  await i18n.changeLanguage("en");
  serve({ ...base, agentIds: ["vega", "atlas"] });
  const group = view();
  await new Promise((r) => setTimeout(r, 50));
  expect(
    group.queryByRole("button", { name: "Project for this conversation" }),
  ).toBeNull();
  cleanup();
  queryClient.clear();
  serve({ ...base, delivery: { transport: "whatsapp", windowEndsAt: null } });
  const customer = view();
  await new Promise((r) => setTimeout(r, 50));
  expect(
    customer.queryByRole("button", { name: "Project for this conversation" }),
  ).toBeNull();
});
