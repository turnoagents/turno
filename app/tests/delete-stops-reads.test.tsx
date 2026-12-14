import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  useBot,
  useBotActivity,
  useBotPlugins,
} from "@/components/bot-profile/use-bot-reads";
import { BotComputer } from "@/components/computer/computer-pane";
import { useRoutineRuns } from "@/components/routines/use-routine-runs";
import {
  deleteAgentMutationKey,
  deleteAgentMutationOptions,
} from "@/lib/agents/mutations";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useConnectionEnding } from "@/lib/plugins/connection-ending";
import { disconnectBrokeredMutationOptions } from "@/lib/plugins/mutations";
import {
  connectionSiblingsQueryOptions,
  pluginKeys,
} from "@/lib/plugins/queries";
import { deleteRoutineMutationOptions } from "@/lib/routines/mutations";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { settleReactWork } from "./settle-react-work";

/*
 * Deleting a Bot, a routine or a connection reads nothing more about it.
 *
 * The screen of the thing deleted stays up for a moment after the delete: its list is still being
 * read again, and that is what takes the screen away. In that moment each reader on screen used to
 * ask once more for something that no longer exists and be answered 404. Each test holds the
 * delete open, forces the refresh the real delete does (`invalidateQueries`), and counts what is
 * asked of the deleted thing, with the delete on its way and after it is done. Brought from
 * CopilotKit/OpenBot (MIT): #1678 (Bot), #1662 (routine runs), #1672 (connection), #1674 (computer).
 */

const originalFetch = globalThis.fetch;
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** Every URL asked, with the DELETE held open until `release()`. */
function serve() {
  const asked: string[] = [];
  let ended = false;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost").pathname;
    const method = init?.method ?? "GET";
    if (method === "DELETE") {
      await gate;
      ended = true;
      return new Response(null, { status: 204 });
    }
    asked.push(url);
    if (url === "/api/plugins/connections")
      return Response.json(ended ? [] : [{ serverId: "s1" }]);
    if (url === "/api/agents") return Response.json([]);
    if (url === "/api/routines")
      return Response.json({ routines: [], hasMore: false });
    // Every key a read here unwraps, so none of them fails and is read again for that.
    return Response.json({
      runs: [],
      agent: {},
      activity: {},
      accounts: [],
      plugins: [],
    });
  }) as typeof fetch;
  return {
    asked,
    release,
    count: (part: string) => asked.filter((url) => url.includes(part)).length,
  };
}

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

const settle = () => act(async () => new Promise((r) => setTimeout(r, 60)));

function BotScreen({ id }: { id: string }) {
  useBot(id);
  useBotActivity(id);
  useBotPlugins(id);
  useQuery(agentListQueryOptions());
  const del = useMutation(deleteAgentMutationOptions(clientOf));
  return (
    <button onClick={() => del.mutate(id)} type="button">
      delete
    </button>
  );
}

let clientOf: QueryClient;

test("an agent being deleted is not read again: not itself, not its activity, not its apps; the list still is", async () => {
  const server = serve();
  clientOf = newClient();
  const view = render(
    <QueryClientProvider client={clientOf}>
      <BotScreen id="b1" />
    </QueryClientProvider>,
  );
  await waitFor(() => {
    expect(server.count("/api/agents/b1")).toBeGreaterThanOrEqual(1);
    expect(server.count("/activity")).toBeGreaterThanOrEqual(1);
    expect(server.count("/api/plugins/for/b1")).toBe(1);
  });
  const before = server.asked.length;
  const listBefore = server.count("/api/agents");

  await act(async () => view.getByText("delete").click());
  await settle();
  // The refresh the page's own delete does, and a poll tick, with the delete still on its way.
  await act(async () => {
    await clientOf.invalidateQueries();
  });
  await settle();
  const ofTheBot = (urls: string[]) =>
    urls.filter((url) => url.includes("b1") || url.includes("/activity"));
  expect(ofTheBot(server.asked.slice(before))).toEqual([]);

  // The delete ends: the same, and the list of Bots is read again.
  server.release();
  await settle();
  await act(async () => {
    await clientOf.invalidateQueries();
  });
  await settle();
  expect(ofTheBot(server.asked.slice(before))).toEqual([]);
  expect(server.count("/api/agents")).toBeGreaterThan(listBefore);
  expect(deleteAgentMutationKey).toEqual(["agents", "delete"]);
});

function RoutineScreen({ id }: { id: string }) {
  useRoutineRuns(id);
  useQuery(routinesQueryOptions());
  const del = useMutation(deleteRoutineMutationOptions(clientOf));
  return (
    <button onClick={() => del.mutate(id)} type="button">
      delete
    </button>
  );
}

test("a routine being deleted does not have its runs asked for again; the list still is", async () => {
  const server = serve();
  clientOf = newClient();
  const view = render(
    <QueryClientProvider client={clientOf}>
      <RoutineScreen id="r1" />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(server.count("/api/routines/r1/runs")).toBe(1));
  const before = server.asked.length;
  const listBefore = server.count("/api/routines");

  await act(async () => view.getByText("delete").click());
  await settle();
  await act(async () => {
    await clientOf.invalidateQueries();
  });
  await settle();
  expect(server.asked.slice(before).filter((u) => u.includes("r1"))).toEqual(
    [],
  );

  server.release();
  await settle();
  await act(async () => {
    await clientOf.invalidateQueries();
  });
  await settle();
  expect(server.asked.slice(before).filter((u) => u.includes("r1"))).toEqual(
    [],
  );
  expect(server.count("/api/routines")).toBeGreaterThan(listBefore);
});

function ConnectionScreen({ serverId }: { serverId: string }) {
  const ending = useConnectionEnding(serverId);
  const list = useQuery({
    queryKey: pluginKeys.connections(),
    queryFn: async () => (await fetch("/api/plugins/connections")).json(),
  });
  // As the app's page does: the connection is read only while the list still has it.
  const connected = (list.data ?? []).some(
    (c: { serverId: string }) => c.serverId === serverId,
  );
  useQuery({
    ...connectionSiblingsQueryOptions(serverId),
    enabled: connected && !ending,
  });
  const del = useMutation(disconnectBrokeredMutationOptions(clientOf));
  return (
    <button onClick={() => del.mutate(serverId)} type="button">
      disconnect
    </button>
  );
}

test("a connection being disconnected is not read again until the list of connections has been; the list still is", async () => {
  const server = serve();
  clientOf = newClient();
  const view = render(
    <QueryClientProvider client={clientOf}>
      <ConnectionScreen serverId="s1" />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(server.count("/connection/siblings")).toBe(1));
  const before = server.asked.length;
  const listBefore = server.count("/api/plugins/connections");

  await act(async () => view.getByText("disconnect").click());
  await settle();
  // The list of connections is left alone here: once it is read after the click it decides again.
  await act(async () => {
    await clientOf.invalidateQueries({
      predicate: (query) => query.queryKey[1] !== "connections",
    });
  });
  await settle();
  expect(server.count("/connection/siblings")).toBe(1);

  server.release();
  await settle();
  // Once the list is newer than the disconnect it decides again; until then nothing asks.
  expect(server.count("/connection/siblings")).toBe(1);
  expect(server.count("/api/plugins/connections")).toBeGreaterThan(listBefore);
  expect(server.asked.length).toBeGreaterThan(before);
});

test("the Computer pane stops drawing, and so reading, an agent's computer once the agent is being deleted", async () => {
  const server = serve();
  clientOf = newClient();
  function Pane() {
    const del = useMutation(deleteAgentMutationOptions(clientOf));
    return (
      <>
        <BotComputer botId="b2" name="Expenses" />
        <button onClick={() => del.mutate("b2")} type="button">
          delete
        </button>
      </>
    );
  }
  const view = render(
    <QueryClientProvider client={clientOf}>
      <Pane />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(server.count("b2")).toBeGreaterThanOrEqual(1));
  await act(async () => view.getByText("delete").click());
  await settle();
  const during = server.count("b2");
  await act(async () => {
    await clientOf.invalidateQueries();
  });
  await settle();
  expect(server.count("b2")).toBe(during);
  server.release();
  await settle();
  await act(async () => {
    await clientOf.invalidateQueries();
  });
  await settle();
  expect(server.count("b2")).toBe(during);
});
