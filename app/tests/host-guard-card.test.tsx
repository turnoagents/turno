import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HostGuardCard } from "@/components/approvals/host-guard-card";
import type { HostGuard } from "@/lib/approvals";
import { settleReactWork } from "./settle-react-work";

/*
 * #147 HOST-GUARD, redrawn in #579: a destructive command on the person's computer asks with its
 * own card. Two answers only (never "for this conversation" or "always"), the verb on the button,
 * the exact command folded away (open on the dangerous), and the Trash line only when the desktop
 * promised it. This file draws the component directly; `approval-card-579.test.tsx` covers the same
 * states through the inbox.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const guard: HostGuard = {
  kind: "delete",
  severity: "normal",
  summary: "Apagar Downloads/relatorios",
  where: "Downloads/relatorios",
  targetName: "relatorios",
  targetParent: "Downloads",
  targetKind: "folder",
  scope: "Fora da pasta de trabalho",
  reason: "Apaga fora da pasta de trabalho do agente.",
  outsideGranted: true,
  itemCount: null,
  toTrash: "all",
  command: "rm -r ~/Downloads/relatorios",
  blockedBy: null,
};

const draw = (
  value: HostGuard,
  actions: { approve?: () => void; decline?: () => void } = {},
  grantId?: string,
) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <HostGuardCard
        error={null}
        grantId={grantId}
        guard={value}
        onApprove={actions.approve ?? (() => {})}
        onDecline={actions.decline ?? (() => {})}
        submitting={false}
      />
    </QueryClientProvider>,
  );

/** The consequence line leads with its first sentence in weight, so its text spans two nodes. */
const sentence = (text: string) => (_: string, element: Element | null) =>
  element?.tagName === "P" && element.textContent === text;

test("a normal request says what would go, offers two answers, and promises no Trash the desktop has not", async () => {
  const view = draw({ ...guard, toTrash: "all" });
  await view.findByText("The agent wants to delete a folder");
  expect(view.getByText("relatorios")).toBeTruthy();
  expect(view.getByText("Downloads")).toBeTruthy();
  expect(
    view.queryByText(sentence("Goes to the Trash. You can get it back.")),
  ).toBeTruthy();
  expect(view.queryByText("rm -r ~/Downloads/relatorios")).toBeNull();
});

test("a command that is not a delete asks to run it, never to delete it for good (#623)", async () => {
  const view = draw({
    ...guard,
    kind: "run",
    summary: "Rodar um comando",
    where: undefined,
    targetName: undefined,
    targetParent: undefined,
    targetKind: undefined,
    scope: "O computador",
    reason: "Um comando que não dá para provar inofensivo.",
    outsideGranted: false,
    toTrash: "none",
    command: "chmod -R 700 ~/Downloads",
  });
  await view.findByText("The agent wants to run a command");
  expect(view.getByText("chmod -R 700 ~/Downloads")).toBeTruthy();
  expect(
    view.getByText(
      sentence(
        "Runs on your computer. What it changes in the files does not come back on its own.",
      ),
    ),
  ).toBeTruthy();
  expect(view.getByRole("button", { name: "Allow once" })).toBeTruthy();
  expect(
    view.queryByText(sentence("Deletes for good. It can't be undone.")),
  ).toBeNull();
  expect(view.queryByRole("button", { name: "Delete" })).toBeNull();
});

test("with the Trash promised, the line appears; with a count, the title says how many", async () => {
  const view = draw({ ...guard, toTrash: "all", itemCount: 12 });
  await view.findByText("The agent wants to delete 12 files");
  expect(view.getByText("Downloads · 12 files")).toBeTruthy();
  expect(
    view.getByText(sentence("Goes to the Trash. You can get it back.")),
  ).toBeTruthy();
});

test("a dangerous request opens the command, fills the destructive button, and never confirms on Enter", async () => {
  let approved = 0;
  const view = draw(
    {
      ...guard,
      severity: "danger",
      summary: "Apagar o computador inteiro",
      scope: "O computador inteiro",
      outsideGranted: false,
      reason: 'O "/*" junta todas as pastas do computador.',
      toTrash: "none",
      command: "rm -rf /tmp/a /*/",
    },
    { approve: () => (approved += 1) },
  );
  await view.findByText("The agent wants to delete a folder");
  expect(
    view.getByText(sentence("Deletes for good. It can't be undone.")),
  ).toBeTruthy();
  // Open by default on the dangerous card.
  expect(view.getByText("rm -rf /tmp/a /*/")).toBeTruthy();
  await userEvent.type(document.body, "{Enter}");
  await settleReactWork();
  expect(approved).toBe(0);
  await userEvent.click(view.getByRole("button", { name: "Allow once" }));
  expect(approved).toBe(1);
});

test("a write the container called outside is reclassified by the desktop, with the grant's own folder", async () => {
  const calls: { command: string; args: unknown }[] = [];
  (
    window as unknown as {
      __TAURI_INTERNALS__?: {
        transformCallback: () => number;
        invoke: (command: string, args: unknown) => Promise<unknown>;
      };
    }
  ).__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: async (command, args) => {
      calls.push({ command, args });
      return false;
    },
  };
  try {
    const view = draw(
      {
        ...guard,
        kind: "write",
        summary: "Gravar /private/tmp/qa/nativo.txt",
        where: "/private/tmp/qa/nativo.txt",
        targetName: "nativo.txt",
        targetParent: "/private/tmp/qa",
        targetKind: "file",
        outsideGranted: true,
        command: "echo ok > /private/tmp/qa/nativo.txt",
      },
      {},
      "grant-1",
    );
    await view.findByText("Saves the file inside the folder you granted.");
    expect(calls).toEqual([
      {
        command: "host_guard_outside",
        args: { grantId: "grant-1", target: "/private/tmp/qa/nativo.txt" },
      },
    ]);
  } finally {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__;
  }
});

test("a request refused before asking draws a card with no answer to give", async () => {
  const view = draw({
    ...guard,
    kind: "uninstall",
    targetKind: "app",
    targetName: "docker",
    summary: "Desinstalar o Docker",
    command: "brew uninstall --cask docker",
    blockedBy: "company",
    blockedReason: "A sua empresa não deixa um agente desinstalar aplicativos.",
  });
  await view.findByText("The agent tried to uninstall an app");
  expect(view.getByText("Blocked")).toBeTruthy();
  expect(
    view.getByText(
      "A sua empresa não deixa um agente desinstalar aplicativos.",
    ),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Uninstall" })).toBeNull();
  expect(view.queryByRole("button", { name: "Decline" })).toBeNull();
});
