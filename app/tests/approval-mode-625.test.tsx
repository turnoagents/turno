import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { ConversationApprovals } from "@/components/approvals/conversation-approvals";
import { HostWriteCard } from "@/components/approvals/host-guard-card";
import { ApprovalSettings } from "@/components/approvals/settings";
import { ToolUndoLine } from "@/components/channels/tool-activity";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/*
 * #625: approvals by mode, on the screen.
 *
 * The shield names Auto or Manual and its panel is that choice, what this conversation allows and
 * the way to every rule. The card says why it asks and offers the three answers, and the line after
 * an Auto delete reads /api/approvals/undos and can put the file back. Settings keeps the mode, the
 * command choice and the server's floors; the old switch and Auto-review are gone.
 */

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;

const AGENT = {
  id: "pixel",
  name: "Pixel",
  title: "Frontend",
  roleDescription: "Builds the interface.",
  avatarSeed: "pixel",
  avatarImageUrl: null,
  visibility: "private",
  endpoint: null,
  builtIn: false,
  hasAuth: true,
  hasCallbackToken: false,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};

const inbox = (mode: "auto" | "manual") => ({
  enabled: mode === "manual",
  requests: [],
  blocked: [],
  rules: [],
  teamRules: [],
  conversationGrants: [
    {
      id: "grant-1",
      threadId: "thread-1",
      botId: "pixel",
      toolRef: "mcp/gmail/send_email",
      effect: "write",
      scope: "*",
      kind: "sending",
      createdAt: "2026-12-01T08:00:00Z",
    },
    {
      id: "reviewer-1",
      threadId: "thread-1",
      botId: "pixel",
      toolRef: "reviewer",
      effect: "*",
      scope: "*",
      kind: "sending",
      source: "reviewer",
      createdAt: "2026-12-01T08:05:00Z",
    },
    {
      id: "reviewer-3",
      threadId: "thread-1",
      botId: "pixel",
      toolRef: "reviewer",
      effect: "*",
      scope: "*",
      source: "reviewer",
      label: "notion: update page",
      createdAt: "2026-12-01T08:07:00Z",
    },
  ],
  reviewerGrants: [
    {
      id: "reviewer-2",
      threadId: "thread-1",
      botId: "pixel",
      kind: "payments",
      createdAt: "2026-12-01T08:06:00Z",
    },
  ],
  preferences: {
    enabled: mode === "manual",
    autoReview: mode === "auto",
    hostCommands: "follow",
    mode,
  },
  team: {
    enforceAutoReview: false,
    customRulesEnabled: true,
    hostCommandsCap: "allow",
    actionKinds: {},
  },
  hostCommands: "follow",
  questions: [],
});

const floors = [
  {
    id: "delete_for_good",
    title: "Delete for good",
    description:
      "Asks before deleting without the Trash. Scripts and programs running in the granted folder can delete files on their own.",
    behaviour: "ask",
    locked: true,
    source: "built_in",
  },
  {
    id: "git",
    title: "Git hooks and config",
    description: "They run code on your computer.",
    behaviour: "deny",
    locked: true,
    source: "built_in",
  },
];

function draw(element: ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {element}
    </QueryClientProvider>,
  );
}

/**
 * One fetch handler for the whole file. The body of every PATCH is kept, so a test can prove the
 * screen sends `mode` and not the legacy `enabled` mirror.
 */
function serve(options: {
  mode?: "auto" | "manual";
  patches?: unknown[];
  undoState?: "available" | "restored";
}) {
  const state = {
    mode: options.mode ?? "auto",
    undoState: options.undoState ?? "available",
    patches: options.patches ?? [],
    revoked: [] as string[],
  };
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (path.startsWith("/api/approvals/undo/") && method === "POST") {
      state.undoState = "restored";
      return Response.json({ restored: true });
    }
    if (path === "/api/approvals/undos")
      return Response.json([
        {
          behaviour: "allow",
          allowedWithUndo: { undoId: "undo-1", label: "notas-velhas.txt" },
          threadId: "thread-1",
          botId: "pixel",
          at: "2026-12-01T09:00:00Z",
          state: state.undoState,
        },
      ]);
    if (path === "/api/approvals/floors") return Response.json(floors);
    if (path === "/api/approvals" && method === "GET")
      return Response.json(inbox(state.mode));
    if (
      path.startsWith("/api/approvals/conversation-grants/") &&
      method === "DELETE"
    ) {
      state.revoked.push(decodeURIComponent(path.split("/").at(-1) ?? ""));
      return Response.json({ revoked: true });
    }
    if (path === "/api/approvals/preferences" && method === "PATCH") {
      const body = JSON.parse(String(init?.body));
      state.patches.push(body);
      state.mode = body.mode ?? state.mode;
      return Response.json({ mode: state.mode });
    }
    if (path === "/api/me")
      return Response.json({
        user: {
          id: "person-1",
          email: "maya@example.com",
          name: "Maya",
          role: "admin",
          needsName: false,
          onboarding: { completed: true },
        },
      });
    if (path === "/api/capabilities")
      return Response.json({ edition: "team", botComputers: true });
    if (path === "/api/agents" || path.startsWith("/api/agents?"))
      return Response.json({ agents: [AGENT] });
    if (path === "/api/settings/preferences")
      return Response.json({
        preferences: {
          skillsReviseRequiresApproval: false,
          delegatedRoutineRequiresApproval: true,
          messageListEmphasis: "thread",
        },
      });
    if (path === "/api/settings/preferences/delegated-routine-policy")
      return Response.json({ required: true });
    return Response.json({});
  }) as unknown as typeof fetch;
  return state;
}

test("the panel reads the mode, not the legacy switch, and sends mode", async () => {
  // enabled is true, the old meaning of Manual; mode says Auto, and Auto is what the panel shows.
  const state = serve({ mode: "auto" });
  const view = draw(<ConversationApprovals threadId="thread-1" />);

  const auto = await view.findByRole("button", { name: /Auto/ });
  expect(auto.getAttribute("aria-pressed")).toBe("true");
  expect(
    view.getByRole("button", { name: /Manual/ }).getAttribute("aria-pressed"),
  ).toBe("false");
  expect(view.queryByText("Always ask before making changes")).toBeNull();
  expect(view.queryByText("Auto-review")).toBeNull();
  expect(view.queryByText("Commands on your computer")).toBeNull();
  expect(view.getByText("Checked by the reviewer: Sending")).toBeTruthy();
  expect(view.getByText("Checked by the reviewer: Paying")).toBeTruthy();
  expect(
    view.getByText("Checked by the reviewer: notion: update page"),
  ).toBeTruthy();
  fireEvent.click(
    view.getByRole("button", {
      name: "Turn off: Checked by the reviewer: Sending",
    }),
  );
  await waitFor(() => expect(state.revoked).toEqual(["reviewer-1"]));

  fireEvent.click(view.getByRole("button", { name: /Manual/ }));
  await waitFor(() => expect(state.patches).toEqual([{ mode: "manual" }]));
});

test("the card says why it asks and offers the three answers", async () => {
  let conversation = 0;
  const card = (grant: boolean) => (
    <HostWriteCard
      agentId="pixel"
      args={{ command: "git -C ~/Projetos/site log --oneline -5" }}
      conversationGrant={grant}
      onAllowConversation={() => conversation++}
      onApprove={() => {}}
      onDecline={() => {}}
      reason="a pasta ~/Projetos/site não foi liberada para este agente."
      submitting={false}
      target={{ displayName: "Projetos" }}
      error={null}
    />
  );

  serve({});
  const view = draw(card(true));
  expect(
    view.container.querySelector('[data-slot="approval-reason"]')?.textContent,
  ).toContain(
    "Asking because: a pasta ~/Projetos/site não foi liberada para este agente.",
  );
  expect(view.getByRole("button", { name: "Decline" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Allow once" })).toBeTruthy();
  const conversationButton = view.getByRole("button", {
    name: "Allow for this conversation",
  });
  fireEvent.click(conversationButton);
  expect(conversation).toBe(1);

  view.rerender(
    <QueryClientProvider client={new QueryClient()}>
      {card(false)}
    </QueryClientProvider>,
  );
  expect(
    view.queryByRole("button", { name: "Allow for this conversation" }),
  ).toBeNull();
  expect(view.getByRole("button", { name: "Allow once" })).toBeTruthy();
});

test("the deleted line reads the undos route and puts the file back", async () => {
  const state = serve({});
  const view = draw(
    <ToolUndoLine
      steps={[
        {
          toolCall: {
            function: {
              arguments: JSON.stringify({ command: "rm notas-velhas.txt" }),
            },
          },
        },
      ]}
      threadId="thread-1"
    />,
  );

  expect(await view.findByText(/notas-velhas.txt/)).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Undo" }));
  expect(await view.findByText("Restored")).toBeTruthy();
  expect(state.undoState).toBe("restored");
});

test("settings keeps the mode, the command choice and the server's floors", async () => {
  const state = serve({ mode: "auto" });
  const view = draw(<ApprovalSettings />);

  expect(await view.findByText("Before an agent acts")).toBeTruthy();
  expect(view.getByText("Approval mode")).toBeTruthy();
  expect(view.getByText("Commands on your computer")).toBeTruthy();
  expect(view.getByText("What asks before it happens")).toBeTruthy();
  expect(view.getByText("Delete for good")).toBeTruthy();
  expect(view.getByText("Git hooks and config")).toBeTruthy();
  expect(view.getByText("Blocked")).toBeTruthy();
  expect(
    view.getByText(
      "Team rules and kinds closed by an admin appear here, locked.",
    ),
  ).toBeTruthy();
  expect(view.queryByText("Always ask before making changes")).toBeNull();
  expect(view.queryByText("Auto-review")).toBeNull();

  fireEvent.click(view.getByRole("button", { name: "Manual" }));
  await waitFor(() => expect(state.patches).toEqual([{ mode: "manual" }]));
});
