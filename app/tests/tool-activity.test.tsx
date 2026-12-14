import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { TurnoChatContext } from "@/lib/turno-chat";
import type { VisibleChatItem } from "../src/components/channels/chat-messages";
import {
  dropRepeatedAppCards,
  groupToolSteps,
  type StepDetails,
  StepRow,
  stepDetails,
  summarise,
  ToolActivity,
  type ToolGroup,
  useDrawnTool,
} from "../src/components/channels/tool-activity";
import i18n from "../src/i18n";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

function call(
  id: string,
  name: string,
  args: Record<string, unknown> = {},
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

const search = (id = "search", result = '"Results"') =>
  call(id, "mcp__exa__web_search_exa", { query: "top 5 GDP 2025" }, result);
const fetch = (urls: string[], id = "fetch") =>
  call(id, "mcp__exa__web_fetch_exa", { urls }, '"Page text"');
// The names this app draws itself, as CopilotKit's renderer registry would list them.
const drawn = (name: string) =>
  name === "showBarChart" || name === "computer_request_help";
const text = (id: string): VisibleChatItem => ({
  kind: "text",
  id,
  role: "assistant",
  text: "Here is what I found.",
});

test("adjacent connector calls fold into one row named after the first", () => {
  const items = [
    search(),
    fetch(["https://imf.org/a"]),
    call("drive", "mcp__google-drive__search_files", { q: "budget" }, '"x"'),
    text("answer"),
  ];
  const grouped = groupToolSteps(items, drawn);
  expect(grouped.map((item) => item.kind)).toEqual(["tools", "text"]);
  expect(grouped[0]).toMatchObject({
    id: "group:search",
    steps: items.slice(0, 3),
  });
});

test("a subtask folds into the same line as the searches beside it, even though the app draws it", () => {
  const subtask = call(
    "subtask",
    "run_subagent",
    { task: "Find five logistics companies." },
    JSON.stringify(
      JSON.stringify({ answer: "Five companies.", threadId: "t", steps: 9 }),
    ),
  );
  const items = [
    subtask,
    search(),
    fetch(["https://a.example/1"]),
    text("answer"),
  ];
  const grouped = groupToolSteps(items, () => true);
  expect(grouped.map((item) => item.kind)).toEqual(["tools", "text"]);
  const steps = items.slice(0, 3).map((item) => stepDetails(item as ToolItem));
  expect(steps[0]).toMatchObject({
    kind: "subtask",
    label: "Subagent",
    detail: "Find five logistics companies.",
    output: "Five companies.",
    failed: false,
  });
  expect(summarise(steps)).toBe(
    "Searched the web, read 1 page and ran a subagent",
  );
  expect(
    summarise([steps[0], steps[0]].filter((step) => step !== undefined)),
  ).toBe("Ran 2 subagents");
});

test("browsing one site names the site; pages on several sites are counted", () => {
  const page = (id: string, href?: string): StepDetails => ({
    id,
    kind: "browser",
    label: "Opened a page",
    ...(href ? { href } : {}),
    pending: false,
    failed: false,
    refused: false,
    pages: 1,
    inputs: [],
  });
  expect(summarise([page("a", "https://www.example.com/")])).toBe(
    "Browsed example.com",
  );
  expect(
    summarise([page("a", "https://gov.uk/a"), page("b", "https://gov.uk/b")]),
  ).toBe("Browsed 2 pages on gov.uk");
  expect(
    summarise([
      page("a", "https://a.example/"),
      page("b", "https://b.example/"),
    ]),
  ).toBe("Browsed 2 pages");
  // A page with no address on record is still counted.
  expect(summarise([page("a")])).toBe("Browsed 1 page");
});

test("one connector call keeps its own line, and anything the app draws stays where it is", () => {
  // Drawn as its own line, inside the one row type a run uses, so a second call does not rebuild it.
  expect(groupToolSteps([search()], drawn)).toMatchObject([
    { kind: "tools", id: "group:search", steps: [search()] },
  ]);
  const chart = call("chart", "showBarChart");
  const help = call("help", "computer_request_help");
  for (const boundary of [chart, help]) {
    const grouped = groupToolSteps([search("a"), boundary, search("b")], drawn);
    expect(grouped.map((item) => item.id)).toEqual([
      "group:a",
      boundary.id,
      "group:b",
    ]);
  }
});

test("a run of tools the app does not draw folds like connector calls do", () => {
  const commands = ["1", "2", "3", "4", "5"].map((n) =>
    call(`cmd${n}`, "run_command", { command: "echo 5" }, '"5"'),
  );
  const grouped = groupToolSteps([...commands, text("answer")], drawn);
  expect(grouped.map((item) => item.kind)).toEqual(["tools", "text"]);
  expect(grouped[0]).toMatchObject({ id: "group:cmd1", steps: commands });
  // On its own it keeps its own line, as a lone connector call does.
  expect(groupToolSteps([commands[0] as ToolItem], drawn)).toMatchObject([
    { kind: "tools", id: "group:cmd1", steps: [commands[0] as ToolItem] },
  ]);
  // And it joins a run of connector calls rather than splitting it.
  const mixed = groupToolSteps([search("a"), commands[0] as ToolItem], drawn);
  expect(mixed.map((item) => item.kind)).toEqual(["tools"]);
});

test("a computer read joins the block instead of splitting the turn (#670)", () => {
  const items: VisibleChatItem[] = [
    { kind: "reasoning", id: "r", text: "Vou ler o arquivo." },
    call(
      "read",
      "computer_read_file",
      { relativePath: "notes.md" },
      '"the notes"',
    ),
    call("run", "host_run_command", { command: "ls" }, '"ok"'),
    { kind: "text", id: "answer", role: "assistant", text: "Pronto." },
  ];
  // The app draws `computer_read_file`; the block already knows how to show it as a read.
  const grouped = groupToolSteps(
    items,
    (name) => name === "computer_read_file",
  );
  expect(grouped.map((item) => item.kind)).toEqual(["work", "text"]);
  expect(grouped[0]).toMatchObject({ id: "work:r" });
  expect(grouped[1]).toMatchObject({ id: "answer" });
});

test("a tool the app draws ends a run, whatever it is called", () => {
  const grouped = groupToolSteps(
    [
      call("a", "run_command", {}, '"x"'),
      call("b", "run_command", {}, '"x"'),
      call("chart", "showBarChart"),
      call("c", "run_command", {}, '"x"'),
    ],
    drawn,
  );
  expect(grouped.map((item) => item.id)).toEqual([
    "group:a",
    "chart",
    "group:c",
  ]);
});

test("a tool step is named in words and counted as tools", () => {
  const steps = ["1", "2", "3", "4", "5"]
    .map((n) => call(n, "run_command", { command: "echo 5" }, '"5"'))
    .map(stepDetails);
  expect(steps[0]).toMatchObject({ kind: "tool", label: "Run command" });
  expect(summarise(steps)).toBe("Used 5 tools");
  expect(
    summarise(
      [
        search(),
        call("t", "runCommand", {}, '"x"'),
        call("u", "read_file", {}, '"x"'),
      ].map(stepDetails),
    ),
  ).toBe("Searched the web and used 2 tools");
});

test("the tools the chat library has a renderer for are the ones the app draws", () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <TurnoChatContext.Provider
      value={
        {
          copilotkit: {
            renderToolCalls: [{ name: "showBarChart" }],
            subscribe: () => ({ unsubscribe() {} }),
          },
        } as never
      }
    >
      {children}
    </TurnoChatContext.Provider>
  );
  const { result } = renderHook(() => useDrawnTool(), { wrapper });
  expect(result.current("showBarChart")).toBe(true);
  expect(result.current("run_command")).toBe(false);
  // Outside a provider nothing is drawn, so nothing is held back from a group.
  const bare = renderHook(() => useDrawnTool());
  expect(bare.result.current("showBarChart")).toBe(false);
});

test("a request to connect the person's own account is never folded away", () => {
  const consent = call(
    "consent",
    "mcp__gmail__send",
    {},
    JSON.stringify(
      'Refused. [team-bot-consent]{"botId":"b","serverId":"gmail"} Use your own Gmail?',
    ),
  );
  const grouped = groupToolSteps([search("a"), consent, search("b")], drawn);
  expect(grouped.map((item) => item.id)).toContain("consent");
});

test("a request to connect an app at all is never folded away either", () => {
  const prompt = call(
    "connect",
    "mcp__notion__search",
    {},
    JSON.stringify(
      'Refused. [connect-app]{"serverId":"srv_notion","title":"Notion"} You have not connected your Notion account. Connect it and ask again.',
    ),
  );
  const grouped = groupToolSteps([search("a"), prompt, search("b")], drawn);
  expect(grouped.map((item) => item.id)).toContain("connect");
});

test("a refusal that needs an administrator, or a lost account, is never folded away either", () => {
  for (const reason of ["shared", "reconnect"]) {
    const prompt = call(
      reason,
      "mcp__composio-gmail__GMAIL_FETCH_EMAILS",
      {},
      JSON.stringify(
        `Refused. [connect-app]{"serverId":"composio-gmail","title":"Gmail","agentId":"expenses","reason":"${reason}"} Gmail needs an account.`,
      ),
    );
    const grouped = groupToolSteps([search("a"), prompt, search("b")], drawn);
    expect(grouped.map((item) => item.id)).toContain(reason);
  }
});

test("the app-access card stays out of a group, even before its answer arrives", () => {
  /*
   * A server tool, so no renderer registers it and the registry cannot say it is drawn. Folded
   * while it ran, the card would land inside "Used N tools" and then jump out once answered.
   */
  for (const result of [
    undefined,
    JSON.stringify(
      '[connect-app]{"serverId":"composio-gmail","title":"Gmail","agentId":"expenses","reason":"access"} Gmail is switched off on this deployment.',
    ),
  ]) {
    const card = call("card", "show_app_access", { app: "gmail" }, result);
    const grouped = groupToolSteps([search("a"), card, search("b")], drawn);
    expect(grouped.map((item) => item.id)).toEqual([
      "group:a",
      "card",
      "group:b",
    ]);
  }
});

test("show_app_access is named in words in a step's details too, and keeps its words to the model out", () => {
  const running = stepDetails(call("card", "show_app_access", { app: "x" }));
  expect(running.label).toBe("Checking app access");
  const done = stepDetails(
    call(
      "card",
      "show_app_access",
      { app: "x" },
      JSON.stringify(
        "This deployment has no app called x, so there is nothing to show. Say so plainly; do not browse to it instead.",
      ),
    ),
  );
  expect(done.label).toBe("Checked app access");
  expect(done.output).toBeUndefined();
});

test("the summary says what was done, never which provider searched", () => {
  const steps = [
    search(),
    fetch(["https://imf.org/a", "https://worldbank.org/b"]),
  ].map(stepDetails);
  expect(summarise(steps)).toBe("Searched the web and read 2 pages");
  expect(JSON.stringify(steps.map((step) => step.label))).not.toContain("exa");
  expect(steps[0]?.detail).toBe("top 5 GDP 2025");
  expect(steps[1]?.detail).toBe("imf.org and 1 more");
  expect(
    summarise(
      [
        call("d1", "mcp__google-drive__search_files", {}, '"x"'),
        call("d2", "mcp__google-drive__read_file", {}, '"x"'),
        call("n", "mcp__notion__search", {}, '"x"'),
      ].map(stepDetails),
    ),
  ).toBe("Used 2 connectors");
  expect(
    summarise(
      [call("d", "mcp__google-drive__search_files", {}, '"x"')].map(
        stepDetails,
      ),
    ),
  ).toBe("Used Google Drive");
});

test("a brokered app is summarised as the app, never with its broker's name", () => {
  const steps = [
    call("l", "mcp__composio-airtable__AIRTABLE_LIST_BASES", {}, '"x"'),
    call("s", "mcp__composio-airtable__AIRTABLE_GET_BASE_SCHEMA", {}, '"x"'),
  ].map(stepDetails);
  expect(summarise(steps)).toBe("Used Airtable");
  expect(steps.map((step) => step.label)).toEqual([
    "List bases",
    "Get base schema",
  ]);
  expect(
    summarise(
      [call("a", "mcp__arcade-Gmail__ListEmails", {}, '"x"')].map(stepDetails),
    ),
  ).toBe("Used Gmail");
});

test("a turn's thought, short text and tools are one block, and the answer stays outside (#649)", () => {
  const items: VisibleChatItem[] = [
    { kind: "text", id: "q", role: "user", text: "Corrija o anexo" },
    {
      kind: "reasoning",
      id: "r1",
      text: "Vou procurar onde o share_file é tratado.",
    },
    {
      kind: "text",
      id: "t1",
      role: "assistant",
      text: "Procurando onde o share_file é tratado",
    },
    call(
      "run",
      "host_run_command",
      { command: "grep -rn share_file app/src" },
      '"chat-transcript.tsx:2880"',
    ),
    call(
      "read",
      "host_read_file",
      { relativePath: "chat-transcript.tsx", startLine: 2880, lineCount: 81 },
      '"..."',
    ),
    { kind: "text", id: "answer", role: "assistant", text: "Pronto." },
  ];
  const grouped = groupToolSteps(items, drawn);
  expect(grouped.map((item) => item.kind)).toEqual(["text", "work", "text"]);
  expect(grouped[1]).toMatchObject({
    id: "work:r1",
    entries: items.slice(1, 5),
  });
  expect(grouped[2]).toMatchObject({ id: "answer" });
});

test("the final report stays outside even when a call follows it (#670)", () => {
  const items: VisibleChatItem[] = [
    { kind: "reasoning", id: "r", text: "Vou ler o arquivo." },
    call("read", "computer_read_file", { relativePath: "notes.md" }, '"x"'),
    {
      kind: "text",
      id: "report",
      role: "assistant",
      text: "Relatório final do trabalho.",
    },
    call(
      "write",
      "host_write_file",
      { path: "report.md", content: "Relatório final do trabalho." },
      '"ok"',
    ),
  ];
  const grouped = groupToolSteps(
    items,
    (name) => name === "computer_read_file",
  );
  expect(grouped.map((item) => item.kind)).toEqual(["work", "text", "tool"]);
  expect(grouped[1]).toMatchObject({ id: "report" });
  expect(grouped[2]).toMatchObject({ id: "write" });
});

test("a question, a help request, a waiting approval and a failed step stay outside the block (#649)", () => {
  const ask = call("ask", "ask_person", {}, '"What should I do?"');
  const help = call("help", "computer_request_help", {}, '"Help"');
  const failed = call(
    "bad",
    "run_command",
    {},
    JSON.stringify("That tool could not be called: timeout"),
  );
  for (const boundary of [ask, help, failed]) {
    const grouped = groupToolSteps([search("a"), boundary, search("b")], drawn);
    expect(grouped.map((item) => item.id)).toEqual([
      "group:a",
      boundary.id,
      "group:b",
    ]);
  }
  const pending = call("pending", "run_command", {}, '"ok"');
  const waiting = groupToolSteps(
    [search("a"), pending, search("b")],
    drawn,
    new Map(),
    { pendingApprovals: new Set(["pending"]) },
  );
  expect(waiting.map((item) => item.id)).toEqual([
    "group:a",
    "pending",
    "group:b",
  ]);
});

test("a refusal and a failure each count as an issue on the folded line", () => {
  const group: ToolGroup = {
    kind: "tools",
    id: "a",
    steps: [
      search("a", JSON.stringify("Refused. Not allowed here.")),
      search("b", JSON.stringify("That tool could not be called: timeout")),
    ],
  };
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ToolActivity group={group} active={false} />
    </QueryClientProvider>,
  );
  expect(view.getByText("2 issues")).toBeDefined();
  // Opened, each step says what became of it.
  fireEvent.click(view.getByText("2 issues"));
  expect(view.getByText("Blocked")).toBeDefined();
  expect(view.getByText("Didn't work")).toBeDefined();
});

test("the computer asking the agent to look again after a handback never reaches the transcript", () => {
  // The turn as it ran: the first page it opened was turned away, it looked, and opened it again.
  const refusal = JSON.stringify({
    ok: false,
    reason: "Take a fresh browser snapshot after handback before acting.",
    staleRefs: true,
    snapshotRequired: true,
  });
  const url = "https://the-internet.herokuapp.com/login";
  const items = [
    call("open", "computer_navigate", { url }, refusal),
    call("look", "computer_snapshot", {}, JSON.stringify({ elements: [] })),
    call(
      "again",
      "computer_navigate",
      { url },
      JSON.stringify({ ok: true, url, title: "The Internet" }),
    ),
  ];
  const grouped = groupToolSteps(items, drawn);
  expect(grouped).toHaveLength(1);
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ToolActivity group={grouped[0] as ToolGroup} active={false} />
    </QueryClientProvider>,
  );
  // Read with the line opened, where its steps are.
  fireEvent.click(view.container.querySelector("summary") as HTMLElement);
  expect(view.queryByText(/fresh browser snapshot/)).toBeNull();
  expect(view.queryByText("Didn't work")).toBeNull();
  expect(view.queryByText(/issue/)).toBeNull();
  expect(view.getAllByText("Opened page")).toHaveLength(1);
  expect(view.getByText("The Internet")).toBeDefined();

  // A handback whose closing snapshot failed says so too, and is a failure the person sees.
  const failed = call(
    "back",
    "computer_navigate",
    { url },
    JSON.stringify({
      ok: false,
      reason: "The assistant's computer could not be reached.",
      handoffStatus: "completed",
      snapshotRequired: true,
    }),
  );
  expect(groupToolSteps([failed], drawn)).toHaveLength(1);
});

test("while running, the line names the step in progress; opened, a step shows its inputs", () => {
  const group: ToolGroup = {
    kind: "tools",
    id: "a",
    steps: [
      search(),
      call("f", "mcp__exa__web_fetch_exa", { urls: ["https://imf.org"] }),
    ],
  };
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ToolActivity group={group} active />
    </QueryClientProvider>,
  );
  expect(view.getByText("Read web pages…")).toBeDefined();
  // The line, then the step in it.
  fireEvent.click(view.getByText("Read web pages…"));
  fireEvent.click(view.getAllByText("Search the web")[0] as HTMLElement);
  expect(view.getByText("query")).toBeDefined();
  expect(view.getAllByText("top 5 GDP 2025").length).toBeGreaterThan(0);
});

test("an app's card is drawn once a turn, even when the agent also asks to show it", () => {
  const refusal = JSON.stringify(
    'Refused. [connect-app]{"serverId":"composio-airtable","title":"Airtable","agentId":"scout"} Connect Airtable and ask again.',
  );
  const shown = JSON.stringify(
    '[connect-app]{"serverId":"composio-airtable","title":"Airtable","agentId":"scout"} Connect Airtable.',
  );
  const items: VisibleChatItem[] = [
    { kind: "text", id: "q1", role: "user", text: "List my bases" },
    call("list", "mcp__composio-airtable__AIRTABLE_LIST_BASES", {}, refusal),
    call("show", "show_app_access", { app: "airtable" }, shown),
    text("a1"),
    { kind: "text", id: "q2", role: "user", text: "Try again" },
    call("show2", "show_app_access", { app: "airtable" }, shown),
  ];
  // The refused call keeps its card; the second card for the same app in that turn is dropped, and
  // a new turn may draw it again.
  expect(dropRepeatedAppCards(items).map((item) => item.id)).toEqual([
    "q1",
    "list",
    "a1",
    "q2",
    "show2",
  ]);
});

test("a group's summary counts tools with the catalogue's plural", () => {
  const steps = ["1", "2"]
    .map((n) => call(n, "run_command", { command: "echo 5" }, '"5"'))
    .map(stepDetails);
  const pt = (
    key: string,
    options: Record<string, unknown> & { defaultValue: string },
  ) => i18n.t(key, { ...options, lng: "pt-BR" });
  expect(summarise(steps, pt)).toBe("Usou 2 ferramentas");
  expect(summarise([steps[0] as StepDetails], pt)).toBe("Usou 1 ferramenta");
});

test("a connector's step carries the app's mark, not the tool key", () => {
  const gmail = stepDetails(call("gmail-mark", "gmail_fetch_emails"));
  expect(gmail.mark).toBe("gmail");
  const marked = render(<StepRow step={gmail} active={false} />);
  // The catalog's artwork may not load in the test bundle; the point is the step never falls back to the key.
  expect(marked.container.querySelector(".tabler-icon-tool")).toBeNull();
  cleanup();

  // A brand with no artwork keeps its initial, never the key either.
  const shopify = stepDetails(call("shopify-mark", "shopify_list_products"));
  expect(shopify.mark).toBeUndefined();
  const initial = render(<StepRow step={shopify} active={false} />);
  expect(initial.container.querySelector(".tabler-icon-tool")).toBeNull();
  expect(
    initial.container.querySelector("span.font-medium.text-sm.leading-none")
      ?.textContent,
  ).toBe("S");
});

test("a connector's brand follows the interface language", async () => {
  const calendar = stepDetails(
    call("calendar", "googlecalendar_find_free_slots"),
  );
  await act(async () => {
    await i18n.changeLanguage("en");
  });
  const english = render(<StepRow step={calendar} active={false} />);
  expect(english.container.textContent).toContain(
    "Google Calendar: Find free slots",
  );

  cleanup();
  const sheets = stepDetails(call("sheets", "googlesheets_list_spreadsheets"));
  await act(async () => {
    await i18n.changeLanguage("pt-BR");
  });
  const portuguese = render(<StepRow step={sheets} active={false} />);
  expect(portuguese.container.textContent).toContain(
    "Planilhas Google: listar planilhas",
  );
  await act(async () => {
    await i18n.changeLanguage("en");
  });
});

test("a conversation with more than one Bot keeps its plain tool lines and every text outside (#649)", () => {
  const items: VisibleChatItem[] = [
    { kind: "text", id: "q", role: "user", text: "Vocês dois, olhem isso" },
    { kind: "reasoning", id: "r1", text: "Vou procurar." },
    search("a"),
    {
      kind: "text",
      id: "first",
      role: "assistant",
      text: "Resposta do primeiro.",
    },
    search("b"),
    {
      kind: "text",
      id: "second",
      role: "assistant",
      text: "Resposta do segundo.",
    },
  ];
  const grouped = groupToolSteps(items, drawn, new Map(), { blocks: false });
  expect(grouped.map((item) => item.kind)).not.toContain("work");
  expect(grouped.map((item) => item.id)).toEqual([
    "q",
    "r1",
    "group:a",
    "first",
    "group:b",
    "second",
  ]);
});

test("a read of an attached file is a file step named by the file's answer", () => {
  const running = stepDetails(
    call("read", "read_attachment", {
      attachment_id: "file-1",
      offset: 120_000,
    }),
  );
  expect(running.kind).toBe("file");
  expect(running.label).toBe("Reading an attached file");
  expect(running.attachment).toEqual({ id: "file-1", parts: 1 });

  const done = stepDetails(
    call(
      "read",
      "read_attachment",
      { attachment_id: "file-1", offset: 120_000 },
      JSON.stringify({
        attachment_id: "file-1",
        name: "survey-export.txt",
        offset: 120_000,
        text: "row,value\n",
        next_offset: 170_000,
        total_length: 512_000,
      }),
    ),
  );
  expect(done.kind).toBe("file");
  expect(done.label).toBe("Read an attached file");
  expect(done.detail).toBe("survey-export.txt");
  expect(done.attachment).toEqual({
    id: "file-1",
    name: "survey-export.txt",
    parts: 1,
  });
  expect(done.output).toBeUndefined();
});
