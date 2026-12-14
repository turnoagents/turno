import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { ComputerFiles } from "@/components/computer/computer-files";
import { ModelLine } from "@/components/computer/computer-panel";
import i18n from "@/i18n";
import { agentKeys } from "@/lib/agents/queries";
import { modelKeys } from "@/lib/models/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * The Files tab reads the Bot's workspace through the server's governed list/read routes, and the
 * model line reads the catalogue rather than inventing a name.
 */

const originalFetch = globalThis.fetch;
let calls: { path: string; body: unknown }[] = [];

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  calls = [];
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function serve(list: unknown, read: unknown = {}) {
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const request =
        input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(request.url, "http://localhost");
      const body = await request.json().catch(() => undefined);
      calls.push({ path: url.pathname, body });
      if (url.pathname.endsWith("/files/list")) return Response.json(list);
      if (url.pathname.endsWith("/files/read")) return Response.json(read);
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

test("the workspace lists folders and opens a file read-only", async () => {
  serve(
    {
      path: ".",
      entries: [
        { path: "notes", kind: "folder" },
        { path: "report.md", kind: "file", bytes: 1200 },
      ],
      truncated: false,
    },
    { path: "report.md", text: "# Hello", truncated: false, bytes: 7 },
  );
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ComputerFiles agentId="hermes" />
    </QueryClientProvider>,
  );
  expect(await view.findByText("notes")).toBeTruthy();
  expect(view.getByText("report.md")).toBeTruthy();
  fireEvent.click(view.getByText("report.md"));
  expect(await view.findByText("# Hello")).toBeTruthy();
  expect(calls).toContainEqual({
    path: "/api/computers/hermes/files/read",
    body: { path: "report.md" },
  });
});

test("a policy refusal is shown, not hidden as an empty folder", async () => {
  globalThis.fetch = Object.assign(
    async () =>
      Response.json(
        { error: "This file is outside this conversation's working folder." },
        { status: 403 },
      ),
    { preconnect: originalFetch.preconnect },
  );
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ComputerFiles agentId="hermes" />
    </QueryClientProvider>,
  );
  expect(
    await view.findByText(
      "This file is outside this conversation's working folder.",
    ),
  ).toBeTruthy();
});

test("the model line uses the conversation pick and the catalogue label", async () => {
  queryClient.setQueryData(agentKeys.detail("hermes"), {
    id: "hermes",
    runsOnOpenBotModel: true,
  } as never);
  queryClient.setQueryData(modelKeys.catalogue, {
    provider: "openai",
    source: "openai",
    exposure: "all",
    default: "gpt-5",
    choosable: true,
    models: [{ id: "gpt-5", label: "GPT-5" }],
  } as never);
  queryClient.setQueryData(modelKeys.conversation("channel-1"), {
    model: null,
    effort: null,
  } as never);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ModelLine agentId="hermes" channelId="channel-1" />
    </QueryClientProvider>,
  );
  expect(await view.findByText("GPT-5")).toBeTruthy();
  expect(view.getByText("AI model")).toBeTruthy();
});

test("no usable model makes the line lead to connecting one, never naming the fallback", async () => {
  queryClient.setQueryData(agentKeys.detail("hermes"), {
    id: "hermes",
    runsOnOpenBotModel: true,
  } as never);
  queryClient.setQueryData(modelKeys.catalogue, {
    provider: "openai",
    source: "openai",
    exposure: "all",
    default: "gpt-6-astra",
    choosable: false,
    usable: false,
    models: [{ id: "gpt-6-astra", label: "GPT-6 Astra" }],
  } as never);
  queryClient.setQueryData(modelKeys.conversation("channel-1"), {
    model: null,
    effort: null,
  } as never);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ModelLine agentId="hermes" channelId="channel-1" />
    </QueryClientProvider>,
  );
  const link = await view.findByRole("link", {
    name: i18n.t("Choose a model"),
  });
  expect(link.getAttribute("href")).toBe("/settings/ai");
  expect(view.container.textContent).not.toContain("GPT-6 Astra");
});

test("an external agent says it uses its own model, not the deployment default", async () => {
  queryClient.setQueryData(agentKeys.detail("scout"), {
    id: "scout",
    runsOnOpenBotModel: false,
    framework: "LangChain",
  } as never);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ModelLine agentId="scout" />
    </QueryClientProvider>,
  );
  expect(await view.findByText("LangChain · own model")).toBeTruthy();
});
