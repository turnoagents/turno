import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import i18n from "@/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { PanelBody } from "@/components/channels/conversation-panel";
import { ComputerChatControls } from "@/components/computer/computer-controls";
import { ComputerViewPanel } from "@/components/computer/computer-panel";
import { ComputersPage } from "@/components/manage/computers-page";
import { agentKeys } from "@/lib/agents/queries";
import { hostAccessKeys } from "@/lib/computers/host-access";
import { computerKeys } from "@/lib/computers/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
  useNoBotComputers,
} from "@/lib/deployment/queries";
import { settleReactWork } from "./settle-react-work";

/*
 * An OpenBot with no computers for Bots says so, and asks nothing about a computer. From
 * CopilotKit/OpenBot (MIT), #1676. The server's answer is `botComputers: false` on
 * `/api/capabilities`; a server that says nothing reads as having computers.
 */

const originalFetch = globalThis.fetch;
beforeAll(async () => {
  // The assertions are written in English; the product's default locale is pt-BR.
  await i18n.changeLanguage("en");
  GlobalRegistrator.register({ url: "http://localhost/" });
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  // The suite's ambient language has been English; leave it as it was.
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** Every path asked, answering `/api/capabilities` with the given `botComputers`. */
function serve(botComputers: boolean | undefined) {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost").pathname;
    asked.push(path);
    if (path === "/api/capabilities")
      return Response.json(
        botComputers === undefined ? {} : { botComputers: botComputers },
      );
    return Response.json(
      { error: "No computers for agents." },
      { status: 503 },
    );
  }) as typeof fetch;
  return {
    asked,
    computerCalls: () => asked.filter((path) => path.includes("/computers")),
  };
}

const settle = () => act(async () => new Promise((r) => setTimeout(r, 80)));

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function Probe() {
  const none = useNoBotComputers();
  return <p>{none === undefined ? "waiting" : none ? "none" : "has"}</p>;
}

test("reads as having computers unless the server says it has none; waits while it has not answered", async () => {
  for (const [says, expected] of [
    [false, "none"],
    [true, "has"],
    [undefined, "has"],
  ] as const) {
    serve(says);
    const view = render(
      <QueryClientProvider client={newClient()}>
        <Probe />
      </QueryClientProvider>,
    );
    expect(view.getByText("waiting")).toBeTruthy();
    await waitFor(() => expect(view.getByText(expected)).toBeTruthy());
    view.unmount();
  }
});

test("the Computer beside a conversation says there are no computers and asks the server nothing about one", async () => {
  const server = serve(false);
  const view = render(
    <QueryClientProvider client={newClient()}>
      <ComputerViewPanel agentId="b1" name="Expenses" />
    </QueryClientProvider>,
  );
  await view.findByText("No computers for agents");
  await settle();
  expect(server.computerCalls()).toEqual([]);
  expect(server.asked.filter((path) => path !== "/api/capabilities")).toEqual(
    [],
  );
});

test("the Computer where there are computers reads the wheel as before", async () => {
  const server = serve(true);
  render(
    <QueryClientProvider client={newClient()}>
      <ComputerViewPanel agentId="b1" name="Expenses" />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(server.computerCalls().length).toBeGreaterThan(0));
});

test("the chat's Computer control does not read who has the wheel where there are no computers", async () => {
  const server = serve(false);
  render(
    <QueryClientProvider client={newClient()}>
      <ComputerChatControls
        computerId="b1"
        noComputers
        onOpenChange={() => undefined}
        open={false}
      />
    </QueryClientProvider>,
  );
  await settle();
  expect(server.computerCalls()).toEqual([]);

  const withComputers = serve(true);
  render(
    <QueryClientProvider client={newClient()}>
      <ComputerChatControls
        computerId="b2"
        onOpenChange={() => undefined}
        open={false}
      />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(withComputers.computerCalls().length).toBeGreaterThan(0),
  );
});

async function renderPage(botComputers: boolean | undefined) {
  const server = serve(botComputers);
  const client = newClient();
  const capabilities: DeploymentCapabilities = {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    ...(botComputers === undefined ? {} : { botComputers }),
  };
  client.setQueryData(deploymentKeys.capabilities(), capabilities);
  client.setQueryData(agentKeys.list(true), []);
  client.setQueryData(agentKeys.list(false), []);
  client.setQueryData(hostAccessKeys.status(), {
    connected: false,
    grants: [],
    pending: [],
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => <ComputersPage /> }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findByRole("heading", { name: /^Computers?$/ });
  await settle();
  return { view, server, client };
}

test("the Computers page says there are none and does not ask for the list", async () => {
  const { view, server, client } = await renderPage(false);
  expect(view.getByText("No computers for agents")).toBeTruthy();
  expect(server.computerCalls()).toEqual([]);
  expect(client.getQueryState(computerKeys.fleet())?.fetchStatus).not.toBe(
    "fetching",
  );
});

test("the Computers page where there are computers asks for the list as before", async () => {
  const { view, server } = await renderPage(true);
  expect(view.queryByText("No computers for agents")).toBeNull();
  expect(server.computerCalls().length).toBeGreaterThan(0);
});

for (const tab of ["browser", "terminal"] as const) {
  test(`the conversation's ${tab} tab says there are no computers and asks the server nothing about one`, async () => {
    const server = serve(false);
    const view = render(
      <QueryClientProvider client={newClient()}>
        <PanelBody
          agentId="b1"
          channelId="c1"
          name="Expenses"
          tab={tab}
          threadId="t1"
        />
      </QueryClientProvider>,
    );
    await view.findByText("No computers for agents");
    await settle();
    expect(server.computerCalls()).toEqual([]);
  });
}

test("the conversation's files tab needs no computer: it lists the conversation's files", async () => {
  const server = serve(false);
  const view = render(
    <QueryClientProvider client={newClient()}>
      <PanelBody
        agentId="b1"
        channelId="c1"
        name="Expenses"
        tab="files"
        threadId="t1"
      />
    </QueryClientProvider>,
  );
  // Since #228 the tab is the conversation's own files, which live in the attachment table, not on a disk.
  expect(await view.findByTestId("conversation-files")).toBeTruthy();
  await settle();
  expect(server.computerCalls()).toEqual([]);
});

test("the conversation's browser tab where there are computers reads the computer as before", async () => {
  const server = serve(true);
  render(
    <QueryClientProvider client={newClient()}>
      <PanelBody
        agentId="b1"
        channelId="c1"
        name="Expenses"
        tab="browser"
        threadId="t1"
      />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(server.computerCalls().length).toBeGreaterThan(0));
});
