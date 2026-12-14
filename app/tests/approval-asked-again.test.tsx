import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { MotionGlobalConfig } from "motion/react";
import { PendingApprovals } from "@/components/approvals/inline-approval";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import i18n from "@/i18n";
import { type ApprovalInboxData, approvalInboxOptions } from "@/lib/approvals";
import { TurnoChatProvider } from "@/lib/turno-chat";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * A request the server asks about again is answered again: the card offers its choices once more.
 *
 * Ported from CopilotKit/OpenBot #3894 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT. The server puts
 * an "Allow once" back in front of the person when it could not carry it out as it was approved (the
 * answer ran out before it was used, or what it changes moved since), and the caption says why.
 * FOUND IN THE SETTINGS MCP V4 END-TO-END RUN (12 Dec 2026): the card that came back still said
 * "Allowed once", from the answer given on it before, with nothing to press. The Bot never replied
 * and "1 thing needs you" stayed until the page was reloaded.
 */

const originalFetch = globalThis.fetch;
const CALL = "call-rename";
let inbox: unknown[] = [];

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  await i18n.changeLanguage("en");
  // A card folds away as it is answered; done at once here, so what is left is what the person sees.
  MotionGlobalConfig.skipAnimations = true;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      if (
        url.pathname === "/api/approvals/approval-1/decision" &&
        init?.method === "POST"
      ) {
        // Answered: the inbox has it approved from now on, as the server's does.
        const decided = {
          ...askedAgain(),
          status: "approved",
          decision: "allow_once",
          decidedAt: new Date().toISOString(),
        };
        inbox = [decided];
        return Response.json(decided);
      }
      if (url.pathname === "/api/approvals")
        return Response.json({
          enabled: true,
          requests: inbox,
          rules: [],
          teamRules: [],
          questions: [],
        });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  inbox = [];
});

afterAll(async () => {
  MotionGlobalConfig.skipAnimations = false;
  await i18n.changeLanguage("en");
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** A turn that called a tool OpenBot asks about, with no answer yet. */
const asked: Message[] = [
  { id: "u1", role: "user", content: "Send Sam the Friday plan." },
  {
    id: "a1",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: CALL,
        type: "function",
        function: {
          name: "mcp__arcade-Slack__SendMessage",
          arguments: JSON.stringify({ channel: "sam", text: "Friday plan" }),
        },
      },
    ],
  },
];

const action = {
  botId: "personal-assistant",
  toolRef: "arcade-Slack/SendMessage",
  effect: "write",
  scope: "arcade-Slack",
  threadId: "thread-1",
  toolCallId: CALL,
  args: { channel: "sam", text: "Friday plan" },
  target: {},
};

const waiting = {
  id: "approval-1",
  status: "pending",
  createdAt: "2026-12-12T10:00:00.000Z",
  action: {
    ...action,
    policy: { behaviour: "ask", source: "default", reason: "Asks first." },
  },
};

/** The same request, back in front of the person, saying why. */
function askedAgain() {
  return {
    id: "approval-1",
    status: "pending",
    createdAt: "2026-12-12T10:00:00.000Z",
    action: {
      ...action,
      policy: {
        behaviour: "ask",
        source: "default",
        reason:
          "Your approval ran out before the Bot used it, so nothing was done. Approve it again to go ahead.",
      },
    },
  };
}

function transcript(messages: Message[]) {
  return (
    <QueryClientProvider client={queryClient}>
      <TurnoChatProvider runtimeUrl="/api/copilotkit" enableInspector={false}>
        <ChatTranscript busy={false} messages={messages} restoring={false} />
      </TurnoChatProvider>
    </QueryClientProvider>
  );
}

const card = (view: ReturnType<typeof render>) =>
  view.findByRole("region", { name: "Waiting for your approval" });

/*
 * Both places a card is drawn: in the step's own place in the transcript, and beside a group of steps
 * folded into one line (`PendingApprovals`, as "Looked for a tool" folds them), where the card stays
 * the same component from the answer to the asking again. The second is where it was found.
 */
const surfaces = [
  ["in the step's own place", () => transcript(asked)],
  [
    "beside a folded group of steps",
    () => (
      <QueryClientProvider client={queryClient}>
        <PendingApprovals toolCallIds={[CALL]} />
      </QueryClientProvider>
    ),
  ],
] as const;

test.each(surfaces)(
  "a request asked again after the person allowed it offers its choices again, %s",
  async (_where, draw) => {
    inbox = [waiting];
    const view = render(draw());
    await within(await card(view)).findByRole("button", {
      name: /Allow once/,
    });

    // The person allows it once; the server takes the answer.
    fireEvent.click(
      within(await card(view)).getByRole("button", { name: /Allow once/ }),
    );
    // The inbox has it answered, as the server's answer said.
    await waitFor(() =>
      expect(
        queryClient
          .getQueryData<ApprovalInboxData>(approvalInboxOptions().queryKey)
          ?.requests.find((one) => one.id === "approval-1")?.status,
      ).toBe("approved"),
    );
    await settleReactWork();

    // The server could not carry it out as approved, and asks again.
    inbox = [askedAgain()];
    await act(() =>
      queryClient.invalidateQueries({
        queryKey: approvalInboxOptions().queryKey,
      }),
    );

    await waitFor(() =>
      expect(
        queryClient
          .getQueryData<ApprovalInboxData>(approvalInboxOptions().queryKey)
          ?.requests.find((one) => one.id === "approval-1")?.status,
      ).toBe("pending"),
    );
    await settleReactWork();
    // The choices are there to press again, not the earlier answer.
    await waitFor(() => {
      const cards = view.getAllByRole("region", {
        name: "Waiting for your approval",
      });
      // One card for the one request, wherever the transcript draws it, and none stuck on the old answer.
      expect(cards.length).toBeGreaterThan(0);
      for (const again of cards) {
        expect(
          within(again).getByRole("radio", { name: /Allow once/ }),
        ).toBeTruthy();
        expect(
          within(again).getByRole("button", { name: /Decline/ }),
        ).toBeTruthy();
        /*
         * Not the answer given before it was asked again. The card's header carries its state; the rows
         * that fold away are left in place here (happy-dom never finishes a fold), where a browser
         * removes them, so the header is what's read.
         */
        const header = again.querySelector("figcaption");
        if (!header) throw new Error("no card header");
        expect(within(header).queryByText("Allowed once")).toBeNull();
      }
    });
    await settleReactWork();
  },
);
