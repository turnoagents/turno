import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { VisibleChatItem } from "@/components/channels/chat-messages";
import type { WorkGroup } from "@/components/channels/tool-activity";
import { WorkBlock } from "@/components/channels/work-block";
import i18n from "@/i18n";

/**
 * #649: the work block draws one turn's thought, short phrases and tools, closed by default, and
 * its header is the button that opens it.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

function call(
  id: string,
  name: string,
  args: Record<string, unknown>,
  result?: string,
): ToolItem {
  return {
    kind: "tool",
    id,
    toolCall: {
      id,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
    ...(result === undefined ? {} : { result }),
  };
}

function group(entries: WorkGroup["entries"]): WorkGroup {
  return {
    kind: "work",
    id: "work:r1",
    startedAt: new Date(2026, 11, 2, 10, 0).toISOString(),
    entries,
  };
}

function draw(block: WorkGroup, active = false) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkBlock
        active={active}
        endedAt={new Date(2026, 11, 2, 10, 4).toISOString()}
        group={block}
      />
    </QueryClientProvider>,
  );
}

const finished = group([
  {
    kind: "text",
    id: "s1",
    role: "assistant",
    text: "Procurando onde o share_file é tratado",
  },
  call(
    "run",
    "host_run_command",
    { command: "grep -rn share_file app/src" },
    "chat-transcript.tsx:2880",
  ),
  call(
    "read",
    "host_read_file",
    { relativePath: "chat-transcript.tsx", startLine: 2880, lineCount: 81 },
    "…",
  ),
  {
    kind: "text",
    id: "s2",
    role: "assistant",
    text: "Corrigindo e cobrindo com teste",
  },
  call(
    "edit",
    "host_edit_file",
    {
      relativePath: "channel-history.ts",
      oldText: "a\nb",
      newText: "a\nb\nc\nd\ne\nf",
    },
    "ok",
  ),
  call(
    "write",
    "host_write_file",
    { relativePath: "share-file.test.tsx", content: "1\n2\n3" },
    "ok",
  ),
]);

test("closed by default, with a finished header that opens the timeline", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = draw(finished);
  const header = view.getByRole("button", { expanded: false });
  expect(header.textContent).toContain("Trabalhou por 4 min · 4 passos");

  fireEvent.click(header);
  expect(header.getAttribute("aria-expanded")).toBe("true");
  expect(view.getByText("Procurando onde o share_file é tratado")).toBeTruthy();
  expect(view.getByText("Rodou")).toBeTruthy();
  expect(view.getByText("grep -rn share_file app/src")).toBeTruthy();
  expect(view.getByText("chat-transcript.tsx · 2880–2960")).toBeTruthy();
  expect(view.getByText("Editou")).toBeTruthy();
  expect(view.getByText("Criou")).toBeTruthy();
  // Four lines were appended; the two unchanged lines are not additions.
  expect(view.getByText("+4")).toBeTruthy();
  expect(view.queryByText("−2")).toBeNull();
  expect(
    Array.from(
      view.container.querySelectorAll('[data-slot="work-block"] p'),
    ).some(
      (paragraph) =>
        paragraph.textContent === "1 arquivo lido · 1 comando · 2 edições",
    ),
  ).toBe(true);
});

test("the live header names the step, and the running command says it is running", async () => {
  await i18n.changeLanguage("en");
  const live = group([
    {
      kind: "text",
      id: "s1",
      role: "assistant",
      text: "Running the tests",
    },
    call("run", "host_run_command", { command: "bun test share-file" }),
  ]);
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkBlock
        active
        agentId="agent-marta"
        group={live}
        liveStartedAt={Date.now() - 134_000}
        liveStep={{
          label: "Running the tests",
          labelIsKey: false,
          actions: 7,
          kind: "tool",
        }}
      />
    </QueryClientProvider>,
  );
  const header = view.getByRole("button", { expanded: false });
  expect(header.textContent).toContain("Running the tests");
  expect(header.textContent).toContain("step 7");
  expect(header.textContent).toContain("2:14");
  fireEvent.click(header);
  expect(view.getByText("Ran")).toBeTruthy();
  expect(view.getByText("bun test share-file")).toBeTruthy();
});
