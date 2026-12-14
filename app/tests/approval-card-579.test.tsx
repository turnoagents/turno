import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InlineApproval } from "@/components/approvals/inline-approval";
import i18n from "@/i18n";
import { forgetCallIdsForTests } from "@/lib/copilot/call-id-alias";
import { settleReactWork } from "./settle-react-work";

/*
 * #579: the approval card in the conversation, in the five states the Figma draws.
 *
 * a: a file write in a granted folder — file, folder, consequence, Allow.
 * b: a delete that goes to the Trash — success row and "Allow once".
 * c: a delete for good, with a count — danger row, command open, Enter does not confirm.
 * d: once answered, the card folds into one line with the agent at the right.
 * e: blocked before asking — reason, no buttons.
 * Plus the "?" hint about the folder the person allowed.
 */

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  forgetCallIdsForTests();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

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

const baseAction = {
  botId: "pixel",
  effect: "write",
  scope: "host-grant-1",
  threadId: "t1",
  runId: "r1",
  toolCallId: "call_1",
  args: {},
  target: null,
  policy: { behaviour: "ask", source: "host", reason: "Asks first." },
};

const guard = {
  kind: "delete",
  severity: "normal",
  summary: "Apagar /tmp/turno-qa-manha",
  where: "/tmp/turno-qa-manha",
  targetName: "turno-qa-manha",
  targetParent: "/tmp",
  targetKind: "folder",
  scope: "Fora da pasta de trabalho",
  reason: "Apaga fora da pasta de trabalho do agente.",
  outsideGranted: true,
  itemCount: null,
  toTrash: "all",
  command: "rm -r /tmp/turno-qa-manha",
  blockedBy: null,
};

const request = (action: Record<string, unknown>, status = "pending") => ({
  id: "req-1",
  status,
  createdAt: "2026-11-30T10:00:00Z",
  decidedAt: null,
  action: { ...baseAction, ...action },
});

function serve(
  requests: Record<string, unknown>[],
  decisions: string[] = [],
  blocked: Record<string, unknown>[] = [],
) {
  forgetCallIdsForTests();
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path === "/api/approvals")
      return Response.json({
        enabled: true,
        rules: [],
        teamRules: [],
        questions: [],
        requests,
        blocked,
      });
    if (path === "/api/agents") return Response.json({ agents: [AGENT] });
    if (path === "/api/approvals/req-1/decision") {
      decisions.push(JSON.parse(String(init?.body)).decision);
      return Response.json({ ok: true });
    }
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

const draw = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <InlineApproval fallback={null} toolCallId="call_1" />
    </QueryClientProvider>,
  );

/** The consequence line leads with its first sentence in weight, so its text spans two nodes. */
const sentence = (text: string) => (_: string, element: Element | null) =>
  element?.tagName === "P" && element.textContent === text;

test("a: a file write names the file and its folder, and Allow answers it", async () => {
  const decisions: string[] = [];
  serve(
    [
      request({
        toolRef: "host/write_file",
        args: {
          path: "/Users/ana/Documentos/Planos/plano-do-trimestre.md",
          content: "# Plano do trimestre\n\n1. Fechar a beta.",
        },
        target: {
          displayName: "Documentos",
          relativePath: "Planos/plano-do-trimestre.md",
        },
      }),
    ],
    decisions,
  );
  const view = draw();
  await view.findByText("Pixel wants to save a file");
  expect(view.getByText("plano-do-trimestre.md")).toBeTruthy();
  expect(view.getByText("~/Documentos/Planos")).toBeTruthy();
  expect(
    view.getByText(
      sentence(
        "Creates the file. If it already exists, the old content is replaced.",
      ),
    ),
  ).toBeTruthy();
  // The write has no shell command; the toggle shows the exact write and its content.
  expect(view.queryByText(/# Plano do trimestre/)).toBeNull();
  await userEvent.click(view.getByRole("button", { name: "See command" }));
  expect(
    view.getByText(/write_file ~\/Documentos\/Planos\/plano-do-trimestre.md/),
  ).toBeTruthy();
  expect(view.getByText(/# Plano do trimestre/)).toBeTruthy();
  await userEvent.click(view.getByRole("button", { name: "Allow once" }));
  await settleReactWork();
  expect(decisions).toEqual(["allow_once"]);
  expect(view.getByText("Saved · plano-do-trimestre.md")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Allow once" })).toBeNull();
});

test("a read command says it only reads, not that it changes files", async () => {
  serve([
    request({
      toolRef: "host/run_command",
      effect: "read",
      args: {
        command: "git -C ~/Projetos/site log --oneline -5",
        writable: false,
      },
      target: { displayName: "Projetos" },
    }),
  ]);
  const view = draw();
  expect(
    await view.findByText(sentence("Only reads. It changes nothing.")),
  ).toBeTruthy();
  expect(
    view.queryByText(
      sentence(
        "Runs on your computer. What it changes in the files does not come back on its own.",
      ),
    ),
  ).toBeNull();
});

test("b: a Trash delete promises the way back, and the ? explains the folder", async () => {
  const decisions: string[] = [];
  serve(
    [request({ toolRef: "host/run_command", hostGuard: guard })],
    decisions,
  );
  const view = draw();
  await view.findByText("Pixel wants to delete a folder");
  expect(view.getByText("turno-qa-manha")).toBeTruthy();
  expect(view.getByText("/tmp")).toBeTruthy();
  expect(
    view.getByText(sentence("Goes to the Trash. You can get it back.")),
  ).toBeTruthy();
  const help = view.getByRole("button", { name: "What does this mean?" });
  expect(help.getAttribute("aria-expanded")).toBe("false");
  await userEvent.click(help);
  expect(help.getAttribute("aria-expanded")).toBe("true");
  expect(
    view.getByText(
      "The agent can already work inside the folder you allowed. This request reaches outside it, so it needs your answer.",
    ),
  ).toBeTruthy();
  // The Trash makes it reversible, so the stripe stays amber, but "Allow once" is still the red answer.
  expect(view.getByRole("button", { name: "Allow once" }).className).toContain(
    "--status-danger",
  );
  await userEvent.click(view.getByRole("button", { name: "Allow once" }));
  await settleReactWork();
  expect(decisions).toEqual(["allow_once"]);
  expect(view.getByText("Deleted · turno-qa-manha")).toBeTruthy();
});

test("c: a delete for good shows the count, opens the command, and Enter does not confirm", async () => {
  const decisions: string[] = [];
  serve(
    [
      request({
        toolRef: "host/run_command",
        hostGuard: {
          ...guard,
          summary: "Apagar 12 arquivos",
          itemCount: 12,
          targetName: "clientes-antigos",
          targetParent: "~/Documentos",
          toTrash: "none",
          command: "rm -r ~/Documentos/clientes-antigos",
        },
      }),
    ],
    decisions,
  );
  const view = draw();
  await view.findByText("Pixel wants to delete 12 files");
  expect(view.getByText("~/Documentos · 12 files")).toBeTruthy();
  expect(
    view.getByText(sentence("Deletes for good. It can't be undone.")),
  ).toBeTruthy();
  // The command is open by default on the dangerous card.
  expect(view.getByText("rm -r ~/Documentos/clientes-antigos")).toBeTruthy();
  fireEvent.keyDown(document.body, { key: "Enter" });
  await settleReactWork();
  expect(decisions).toEqual([]);
  await userEvent.click(view.getByRole("button", { name: "Allow once" }));
  await settleReactWork();
  expect(decisions).toEqual(["allow_once"]);
});

test("d: once declined, the card folds into one line with the agent at the right", async () => {
  const decisions: string[] = [];
  serve(
    [request({ toolRef: "host/run_command", hostGuard: guard })],
    decisions,
  );
  const view = draw();
  await view.findByText("Pixel wants to delete a folder");
  await userEvent.click(view.getByRole("button", { name: "Decline" }));
  await settleReactWork();
  expect(decisions).toEqual(["deny"]);
  expect(view.getByText("Declined · turno-qa-manha")).toBeTruthy();
  expect(view.getByText("Pixel")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Allow once" })).toBeNull();
  expect(
    view.queryByText(sentence("Goes to the Trash. You can get it back.")),
  ).toBeNull();
});

test("e: a blocked delete says what was tried, why, and offers no buttons", async () => {
  serve(
    [],
    [],
    [
      request(
        {
          toolRef: "host/run_command",
          hostGuard: {
            ...guard,
            blockedBy: "company",
            blockedReason: "A sua empresa não deixa um agente apagar arquivos.",
          },
        },
        "blocked",
      ),
    ],
  );
  const view = draw();
  await view.findByText("Pixel tried to delete a folder");
  expect(view.getByText("Blocked")).toBeTruthy();
  expect(
    view.getByText("A sua empresa não deixa um agente apagar arquivos."),
  ).toBeTruthy();
  expect(view.getByText("The agent was told and won't run it.")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Allow once" })).toBeNull();
  expect(view.queryByRole("button", { name: "Decline" })).toBeNull();
});
