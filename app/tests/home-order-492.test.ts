import { expect, test } from "bun:test";
import { homeAgentsInOrder } from "@/lib/agents/home-order";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ChannelSummary } from "@/lib/channels/queries";

function agent(id: string): AgentProfile {
  return {
    avatarSeed: id,
    builtIn: false,
    canManage: true,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    hidden: false,
    id,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    mine: true,
    name: id,
    pinned: false,
    roleDescription: "",
    systemOwned: false,
    title: `Title ${id}`,
    visibility: "private",
  };
}

function main(
  id: string,
  agentId: string,
  lastMessageAt: string | null,
  lastMessage = "Mensagem",
): ChannelSummary {
  return {
    active: true,
    agentIds: [agentId],
    createdAt: "2026-11-01T10:00:00.000Z",
    id,
    lastMessage,
    lastMessageAgentId: lastMessageAt ? "bot" : null,
    lastMessageAt,
    lastReadAt: null,
    mainAgentId: agentId,
    name: agentId,
    pinned: false,
    summary: null,
    threadId: `thread-${id}`,
  };
}

test("the order is the main conversation the tap opens, newest first", () => {
  const agents = [agent("a"), agent("b"), agent("c")];
  const channels = [
    main("chat-a", "a", "2026-11-20T10:00:00.000Z"),
    main("chat-b", "b", "2026-11-22T10:00:00.000Z"),
    // A subject is not the conversation a card opens and must not order it.
    {
      ...main("subject-c", "c", "2026-11-23T10:00:00.000Z"),
      mainAgentId: null,
    },
  ];
  const order = homeAgentsInOrder(agents, channels);
  expect(order.map((row) => row.agent.id)).toEqual(["b", "a", "c"]);
  expect(order[0]?.channel?.id).toBe("chat-b");
  expect(order[2]?.channel).toBeUndefined();
});

test("an agent without a conversation or without a message is at the end, in roster order", () => {
  const agents = [agent("a"), agent("b"), agent("c"), agent("d")];
  const channels = [
    main("chat-a", "a", "2026-11-20T10:00:00.000Z"),
    main("chat-b", "b", null),
  ];
  const order = homeAgentsInOrder(agents, channels);
  expect(order.map((row) => row.agent.id)).toEqual(["a", "b", "c", "d"]);
  expect(order[1]?.at).toBeNull();
});

test("a tie keeps the roster's order, and a new message moves that agent up", () => {
  const agents = [agent("a"), agent("b"), agent("c")];
  const at = "2026-11-20T10:00:00.000Z";
  const channels = [
    main("chat-a", "a", at),
    main("chat-b", "b", at),
    main("chat-c", "c", "2026-11-19T10:00:00.000Z"),
  ];
  expect(
    homeAgentsInOrder(agents, channels).map((row) => row.agent.id),
  ).toEqual(["a", "b", "c"]);

  const updated = [
    main("chat-a", "a", at),
    main("chat-b", "b", "2026-11-24T10:00:00.000Z"),
    main("chat-c", "c", "2026-11-19T10:00:00.000Z"),
  ];
  expect(homeAgentsInOrder(agents, updated).map((row) => row.agent.id)).toEqual(
    ["b", "a", "c"],
  );
});
