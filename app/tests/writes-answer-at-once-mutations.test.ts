/**
 * The real write factories, through a real QueryClient, answering before the lists are read again
 * (#768, ported from CopilotKit/OpenBot #3063 / e17e9b47, MIT).
 *
 * `writes-answer-at-once-768.test.ts` covers the cache helpers; this file drives the mutation
 * options themselves, the way the screens do, so a factory that forgot to call a helper fails here.
 */
import { afterEach, expect, test } from "bun:test";
import { type InfiniteData, QueryClient } from "@tanstack/react-query";
import {
  createAgentMutationOptions,
  deleteAgentMutationOptions,
  setAgentHiddenMutationOptions,
} from "../src/lib/agents/mutations";
import { type AgentProfile, agentKeys } from "../src/lib/agents/queries";
import {
  deleteChannelMutationOptions,
  renameChannelMutationOptions,
} from "../src/lib/channels/mutations";
import { type ChannelPage, channelKeys } from "../src/lib/channels/queries";
import { shownPersonRole, shownRoutineEnabled } from "../src/lib/in-background";
import { setPersonRoleMutationOptions } from "../src/lib/people/mutations";
import {
  type PeoplePage,
  type Person,
  peopleKeys,
} from "../src/lib/people/queries";
import {
  deleteRoutineMutationOptions,
  setRoutineEnabledMutationOptions,
  updateRoutineMutationOptions,
} from "../src/lib/routines/mutations";
import {
  type RoutineRecord,
  type RoutinesPage,
  routineKeys,
} from "../src/lib/routines/queries";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

type SeenRequest = { url: string; init: RequestInit | undefined };

function capturingFetch(status: number, body: unknown) {
  const seen: SeenRequest[] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    seen.push({ url: String(url), init });
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return seen;
}

const context = (queryClient: QueryClient) => ({
  client: queryClient,
  meta: undefined,
});
const later = undefined as never;

const bot = (id: string, name: string): AgentProfile =>
  ({
    id,
    name,
    title: "Powered by Turno",
    roleDescription: "",
    avatarSeed: name,
    visibility: "private",
    endpoint: null,
    builtIn: true,
    hasAuth: false,
    hasCallbackToken: false,
    hidden: false,
    pinned: false,
    systemOwned: false,
    canManage: true,
    mine: true,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
  }) as AgentProfile;

const person = (id: string, role: Person["role"]): Person => ({
  id,
  email: `${id}@example.com`,
  name: id,
  image: null,
  role,
  providers: ["email"],
  lastSignedInAt: null,
  revoked: false,
  configuredAdmin: false,
});

const routine = (
  id: string,
  overrides: Partial<RoutineRecord> = {},
): RoutineRecord => ({
  id,
  agentId: "bot-1",
  schedule: "Every day at 9 AM",
  timezone: "America/Sao_Paulo",
  instruction: "Send the report.",
  title: "Morning report",
  channel: { id: "c1", name: null, title: null, gone: false },
  dedicatedChannel: false,
  enabled: true,
  nextRunAt: "2026-12-08T12:00:00.000Z",
  lastRun: null,
  recentRuns: [],
  ...overrides,
});

const routinePage = (record: RoutineRecord): RoutinesPage => ({
  routines: [record],
  sweep: { lastSweptAt: null, working: false },
});

const peoplePage = (record: Person): InfiniteData<PeoplePage> => ({
  pages: [{ people: [record], nextCursor: null }],
  pageParams: [null],
});

test("creating a Bot answers with the Bot in its page and list before the lists are read again", async () => {
  const made = bot("bot-2", "Expense Review");
  const seen = capturingFetch(201, { agent: made });
  const queryClient = new QueryClient();
  queryClient.setQueryData(agentKeys.detail("bot-2"), undefined);
  queryClient.setQueryData(agentKeys.list(false), [bot("bot-1", "General")]);
  const options = createAgentMutationOptions(queryClient);

  const answer = await options.mutationFn?.(
    {
      name: "Expense Review",
      title: "Powered by Turno",
      roleDescription: "",
      visibility: "private",
    },
    context(queryClient),
  );
  const returned = options.onSuccess?.(answer!, later, later, later);

  expect(seen[0]?.url).toBe("/api/agents");
  expect(seen[0]?.init?.method).toBe("POST");
  // Not waiting for the refetch is the whole point: a promise here is a press held.
  expect(returned).toBeUndefined();
  expect(
    queryClient.getQueryData<AgentProfile>(agentKeys.detail("bot-2"))?.name,
  ).toBe("Expense Review");
  expect(
    queryClient
      .getQueryData<AgentProfile[]>(agentKeys.list(false))
      ?.map((each) => each.id),
  ).toEqual(["bot-1", "bot-2"]);
});

test("deleting a Bot takes it off the visible and the hidden lists at once", async () => {
  const seen = capturingFetch(204, undefined);
  const queryClient = new QueryClient();
  queryClient.setQueryData(agentKeys.detail("bot-1"), bot("bot-1", "General"));
  queryClient.setQueryData(agentKeys.list(false), [bot("bot-1", "General")]);
  queryClient.setQueryData(agentKeys.list(true), [bot("bot-1", "General")]);
  const options = deleteAgentMutationOptions(queryClient);

  await options.mutationFn?.("bot-1", context(queryClient));
  await options.onSuccess?.(later, "bot-1", later, later);

  expect(seen[0]?.url).toBe("/api/agents/bot-1");
  expect(seen[0]?.init?.method).toBe("DELETE");
  expect(queryClient.getQueryData(agentKeys.detail("bot-1"))).toBeUndefined();
  expect(
    queryClient.getQueryData<AgentProfile[]>(agentKeys.list(false)),
  ).toEqual([]);
  expect(
    queryClient.getQueryData<AgentProfile[]>(agentKeys.list(true)),
  ).toEqual([]);
});

test("hiding a Bot drops it from the roster at once", async () => {
  capturingFetch(200, { ok: true });
  const queryClient = new QueryClient();
  queryClient.setQueryData(agentKeys.detail("bot-1"), bot("bot-1", "General"));
  queryClient.setQueryData(agentKeys.list(false), [bot("bot-1", "General")]);
  const options = setAgentHiddenMutationOptions(queryClient);

  await options.mutationFn?.(
    { agentId: "bot-1", hidden: true },
    context(queryClient),
  );
  options.onSuccess?.(later, { agentId: "bot-1", hidden: true }, later, later);

  expect(
    queryClient.getQueryData<AgentProfile[]>(agentKeys.list(false)),
  ).toEqual([]);
  expect(
    queryClient.getQueryData<AgentProfile>(agentKeys.detail("bot-1"))?.hidden,
  ).toBe(true);
});

test("a routine's switch answers at once and shows the pressed value while pending", async () => {
  const seen = capturingFetch(200, { enabled: false });
  const queryClient = new QueryClient();
  const record = routine("r1");
  queryClient.setQueryData(routineKeys.list(), routinePage(record));
  const options = setRoutineEnabledMutationOptions(queryClient);

  // The switch's pending value is what the row draws, and it goes back when the write ends.
  expect(
    shownRoutineEnabled(record, {
      isPending: true,
      variables: { id: "r1", enabled: false },
    }),
  ).toBe(false);
  expect(shownRoutineEnabled(record, { isPending: false })).toBe(true);

  const answer = await options.mutationFn?.(
    { id: "r1", enabled: false },
    context(queryClient),
  );
  const returned = options.onSuccess?.(
    answer!,
    { id: "r1", enabled: false },
    later,
    later,
  );

  expect(seen[0]?.url).toBe("/api/routines/r1/enabled");
  expect(returned).toBeUndefined();
  expect(
    queryClient
      .getQueryData<RoutinesPage>(routineKeys.list())
      ?.routines.find((each) => each.id === "r1")?.enabled,
  ).toBe(false);
});

test("editing a routine puts the server's routine on the list before the read", async () => {
  capturingFetch(200, { routine: routine("r1", { title: "Evening report" }) });
  const queryClient = new QueryClient();
  queryClient.setQueryData(routineKeys.list(), routinePage(routine("r1")));
  const options = updateRoutineMutationOptions(queryClient);

  const answer = await options.mutationFn?.(
    { id: "r1", title: "Evening report" },
    context(queryClient),
  );
  options.onSuccess?.(
    answer!,
    { id: "r1", title: "Evening report" },
    later,
    later,
  );

  expect(
    queryClient
      .getQueryData<RoutinesPage>(routineKeys.list())
      ?.routines.find((each) => each.id === "r1")?.title,
  ).toBe("Evening report");
});

test("deleting a routine takes it off the list at once", async () => {
  capturingFetch(204, undefined);
  const queryClient = new QueryClient();
  queryClient.setQueryData(routineKeys.list(), routinePage(routine("r1")));
  const options = deleteRoutineMutationOptions(queryClient);

  await options.mutationFn?.("r1", context(queryClient));
  // Local cleanup (the run's reads) before the list write; no refetch is awaited.
  await options.onSuccess?.(later, "r1", later, later);

  expect(
    queryClient.getQueryData<RoutinesPage>(routineKeys.list())?.routines,
  ).toEqual([]);
});

test("a person's role answers at once and shows the picked role while pending", async () => {
  capturingFetch(200, { person: person("u1", "admin") });
  const queryClient = new QueryClient();
  const before = person("u1", "user");
  queryClient.setQueryData(peopleKeys.list(""), peoplePage(before));
  const options = setPersonRoleMutationOptions(queryClient);

  expect(
    shownPersonRole(before, {
      isPending: true,
      variables: { userId: "u1", role: "admin" },
    }),
  ).toBe("admin");
  expect(shownPersonRole(before, { isPending: false })).toBe("user");
  expect(
    shownPersonRole(person("u2", "user"), {
      isPending: true,
      variables: { userId: "u1", role: "admin" },
    }),
  ).toBe("user");

  const answer = await options.mutationFn?.(
    { userId: "u1", role: "admin" },
    context(queryClient),
  );
  options.onSuccess?.(answer!, { userId: "u1", role: "admin" }, later, later);

  expect(
    queryClient.getQueryData<InfiniteData<PeoplePage>>(peopleKeys.list(""))
      ?.pages[0]?.people[0]?.role,
  ).toBe("admin");
});

test("renaming and deleting a conversation leave every list already correct", async () => {
  capturingFetch(204, undefined);
  const queryClient = new QueryClient();
  const row = {
    id: "c1",
    name: "Assistant",
    agentIds: ["bot-1"],
    threadId: "t1",
    active: true,
    summary: null,
    lastMessage: "hello",
    lastMessageAt: "2026-12-07T12:00:00.000Z",
    lastMessageAgentId: "bot-1",
    createdAt: "2026-12-07T11:00:00.000Z",
    pinned: false,
    lastReadAt: null,
  };
  const page: InfiniteData<ChannelPage> = {
    pages: [{ channels: [row], nextCursor: null }],
    pageParams: [""],
  };
  queryClient.setQueryData(channelKeys.list(), page);
  queryClient.setQueryData(channelKeys.searches(), page);
  queryClient.setQueryData(channelKeys.byBot("bot-1"), page);

  const rename = renameChannelMutationOptions(queryClient);
  await rename.mutationFn?.(
    { channelId: "c1", title: "Quarterly budget" },
    context(queryClient),
  );
  rename.onSuccess?.(
    later,
    { channelId: "c1", title: "Quarterly budget" },
    later,
    later,
  );

  const named = (key: readonly unknown[]) =>
    queryClient.getQueryData<InfiniteData<ChannelPage>>(key)?.pages[0]
      ?.channels[0]?.summary;
  expect(named(channelKeys.list())).toBe("Quarterly budget");
  expect(named(channelKeys.searches())).toBe("Quarterly budget");
  expect(named(channelKeys.byBot("bot-1"))).toBe("Quarterly budget");

  const remove = deleteChannelMutationOptions(queryClient);
  await remove.mutationFn?.("c1", context(queryClient));
  remove.onSuccess?.(later, "c1", later, later);

  for (const key of [
    channelKeys.list(),
    channelKeys.searches(),
    channelKeys.byBot("bot-1"),
  ]) {
    expect(
      queryClient.getQueryData<InfiniteData<ChannelPage>>(key)?.pages[0]
        ?.channels,
    ).toEqual([]);
  }
});
