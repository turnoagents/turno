import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { toVisibleChatItems } from "@/components/channels/chat-messages";
import type { WorkEntry, WorkGroup } from "@/components/channels/tool-activity";
import { WorkBlock } from "@/components/channels/work-block";
import {
  afterCutResults,
  holdLiveWindow,
  readBack,
  readBackWhenCut,
} from "@/lib/copilot/live-window";
import { forgetHeldRunParts, partsByReference } from "@/lib/copilot/run-parts";
import { deploymentKeys } from "@/lib/deployment/queries";
import { asText } from "@/lib/plugins/tool-result";
import type { AbstractAgent } from "@/lib/turno-chat";

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  forgetHeldRunParts();
});
afterAll(() => GlobalRegistrator.unregister());

type FakeSubscriber = {
  onEvent?: (payload: {
    messages: Message[];
  }) => { messages?: Message[] } | undefined;
};

function fakeAgent(initial: Message[] = []) {
  let messages = [...initial];
  const subscribers = new Set<FakeSubscriber>();
  return {
    get messages() {
      return messages;
    },
    setMessages(next: Message[]) {
      messages = next;
    },
    subscribe(sub: FakeSubscriber) {
      subscribers.add(sub);
      return { unsubscribe: () => subscribers.delete(sub) };
    },
    emitEvent() {
      for (const sub of subscribers) {
        const next = sub.onEvent?.({ messages });
        if (next?.messages) messages = next.messages;
      }
    },
  };
}

describe("Item 2 (#682) — long turn work block and live window", () => {
  it("mounts 0 work-step nodes while closed and mounts them when opened", () => {
    const entries: WorkEntry[] = [];
    for (let index = 0; index < 200; index += 1) {
      entries.push({
        kind: "tool",
        id: `call-${index}`,
        toolCall: {
          id: `call-${index}`,
          type: "function",
          function: {
            name: "host_read_file",
            arguments: JSON.stringify({ path: `/tmp/file-${index}.ts` }),
          },
        },
        result: `content-${index}`,
      });
    }
    const group: WorkGroup = {
      kind: "work",
      id: "work:long",
      entries,
    };
    const queryClient = new QueryClient();
    const { container, getByRole } = render(
      <QueryClientProvider client={queryClient}>
        <WorkBlock active={false} group={group} />
      </QueryClientProvider>,
    );

    expect(container.querySelectorAll("[data-work-step]").length).toBe(0);

    fireEvent.click(getByRole("button"));
    expect(container.querySelectorAll("[data-work-step]").length).toBe(1);
    // An opened block mounts the latest steps only; the rest stay one "Show earlier" away.
    expect(container.querySelectorAll("li").length).toBe(25);
    for (let page = 0; page < 7; page += 1) {
      const earlier = container.querySelector(
        '[data-slot="work-block-show-earlier"]',
      );
      if (!earlier) throw new Error("Show earlier is missing");
      fireEvent.click(earlier);
    }
    expect(container.querySelectorAll("li").length).toBe(200);
    expect(
      container.querySelector('[data-slot="work-block-show-earlier"]'),
    ).toBeNull();
  });

  it("caches large decoded JSON tool results in asText", () => {
    const payload = JSON.stringify("x".repeat(2_000));
    const first = asText(payload);
    const second = asText(payload);
    expect(first).toBe("x".repeat(2_000));
    expect(second).toBe(first);
  });

  it("shortens old long results outside the newest page, keeps computer/subagent/research whole, and sends runs after the last cut result", async () => {
    const messages: Message[] = [{ id: "u-0", role: "user", content: "start" }];
    const bigBody = "A".repeat(4_000);
    // 35 tool calls => 71 messages total, well outside the newest window of 40 messages.
    for (let index = 0; index < 35; index += 1) {
      const toolName =
        index === 0
          ? "computer_screenshot"
          : index === 1
            ? "run_subagent"
            : index === 2
              ? "mcp__parallel__web_search"
              : "mcp__github__get_file";
      messages.push({
        id: `a-${index}`,
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: `tc-${index}`,
            type: "function",
            function: { name: toolName, arguments: "{}" },
          },
        ],
      });
      messages.push({
        id: `t-${index}`,
        role: "tool",
        toolCallId: `tc-${index}`,
        content: `${index}:${bigBody}`,
      });
    }

    const agent = fakeAgent(messages);
    const stop = holdLiveWindow(agent as unknown as AbstractAgent, {
      allowed: () => true,
      threadId: "thread-long-682",
      agentId: "agent-1",
    });

    agent.emitEvent();

    const byCallId = new Map(
      agent.messages
        .filter(
          (m): m is Extract<Message, { role: "tool" }> => m.role === "tool",
        )
        .map((m) => [m.toolCallId, m.content]),
    );

    // Protected tools stay whole even outside the newest 40 messages
    expect(byCallId.get("tc-0")).toBe(`0:${bigBody}`);
    expect(byCallId.get("tc-1")).toBe(`1:${bigBody}`);
    expect(byCallId.get("tc-2")).toBe(`2:${bigBody}`);

    // Ordinary old long result is shortened
    expect((byCallId.get("tc-3") ?? "").length).toBeLessThan(1_000);

    // Newest tool results inside the window stay whole
    expect(byCallId.get("tc-34")).toBe(`34:${bigBody}`);

    // afterCutResults starts strictly after the last shortened tool result
    const cutStart = afterCutResults("thread-long-682", agent.messages);
    expect(cutStart).toBeDefined();
    const keptAfterCut = agent.messages.slice(cutStart);
    expect(keptAfterCut[0]?.id).toBeTruthy();
    expect(
      keptAfterCut.some(
        (m) => (m as { toolCallId?: string }).toolCallId === "tc-3",
      ),
    ).toBe(false);

    // partsByReference sends only messages after the cut with openbotRunParts.history.before
    const queries = new QueryClient();
    queries.setQueryData(deploymentKeys.capabilities(), {
      runPartsByReference: true,
      runHistoryByReference: true,
      runStateByReference: true,
    });
    let postedBody: Record<string, unknown> | undefined;
    const wrapped = partsByReference(async (_url, init) => {
      postedBody = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      return new Response("{}", { status: 200 });
    }, queries);
    await wrapped("/api/copilot/agent/agent-1/run", {
      method: "POST",
      body: JSON.stringify({
        threadId: "thread-long-682",
        messages: agent.messages,
        tools: [],
        context: [],
      }),
    });
    const sentMessages = (postedBody?.messages ?? []) as Array<{
      id?: string;
      toolCallId?: string;
    }>;
    expect(sentMessages.some((m) => m.toolCallId === "tc-3")).toBe(false);
    const runParts = (
      postedBody?.context as
        | { openbotRunParts?: { history?: { before?: string } } }
        | undefined
    )?.openbotRunParts;
    expect(runParts?.history?.before).toBe(keptAfterCut[0]?.id);

    // readBackWhenCut restores the full result from the stored thread via readBack
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          messages: [
            {
              id: "t-3",
              role: "tool",
              toolCallId: "tc-3",
              content: `3:${bigBody}`,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;
    try {
      readBackWhenCut("tc-3");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(readBack("tc-3")).toBe(`3:${bigBody}`);
      const items = toVisibleChatItems(agent.messages);
      const step3 = items.find(
        (item) => item.kind === "tool" && item.toolCall.id === "tc-3",
      );
      expect(step3?.kind === "tool" ? step3.result : undefined).toBe(
        `3:${bigBody}`,
      );
    } finally {
      globalThis.fetch = originalFetch;
      stop();
    }
  });
});
