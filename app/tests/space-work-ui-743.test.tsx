import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  SpaceApprovalBar,
  SpaceHandoffBrief,
  SpaceWorkChip,
  SpaceWorkPanel,
  workDuration,
} from "@/components/channels/space-work";
import i18n from "@/i18n";
import type { GroupMessage, SpacePendingApproval } from "@/lib/groups";
import { settleReactWork } from "./settle-react-work";

/**
 * "Ver o trabalho" nos Espaços (Figma Espaços 1, 2, 3 e 5, #743): the chip under a Bot's answer opens
 * its steps beside the conversation; the approval bar gives buttons only to the person whose turn it
 * is; the handoff brief shows its four fields.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function wrap(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

const answer: GroupMessage = {
  id: "m4",
  channelId: "c1",
  ownerUserId: "u1",
  agentId: "pixel",
  threadId: null,
  text: "Feito.",
  status: "completed",
  createdAt: new Date().toISOString(),
  work: { steps: 9, durationMs: 7 * 60_000 },
} as GroupMessage;

test("the duration reads the way the frame writes it", () => {
  expect(workDuration(7 * 60_000)).toBe("7 min");
  expect(workDuration(40_000)).toBe("40 s");
  expect(workDuration(10)).toBe("1 s");
});

test("the chip opens the panel with the steps, five first and the rest on request", async () => {
  const steps = Array.from({ length: 9 }, (_, i) => ({
    title: `Step ${i + 1}`,
    at: new Date().toISOString(),
  }));
  const asked: string[] = [];
  global.fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return Response.json({
      messageId: "m4",
      agentId: "pixel",
      status: "completed",
      steps,
      answeredAt: new Date().toISOString(),
      durationMs: 420_000,
      threadLink: "/channel/x",
      canOpenThread: true,
    });
  }) as unknown as typeof fetch;
  const view = wrap(
    <>
      <SpaceWorkChip agentName="Pixel" channelId="c1" message={answer} />
      <SpaceWorkPanel channelId="c1" />
    </>,
  );
  const chip = view.getByTestId("space-work-chip");
  expect(chip.textContent).toContain("See the work");
  expect(chip.textContent).toContain("9 steps taken · 7 min");
  fireEvent.click(chip);
  await waitFor(() => expect(view.getByText("Step 1")).toBeTruthy());
  expect(
    asked.some((url) => url.includes("/api/groups/c1/messages/m4/work")),
  ).toBe(true);
  expect(view.queryByText("Step 6")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Show the other 4" }));
  expect(view.getByText("Step 9")).toBeTruthy();
  expect(view.getByText("Open Pixel's thread")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Close" }));
  expect(view.queryByTestId("space-work-panel")).toBeNull();
});

test("a step is named by its tool, in the person's language, and never by a raw identifier", async () => {
  const at = new Date().toISOString();
  global.fetch = (async () =>
    Response.json({
      messageId: "m4",
      agentId: "pixel",
      status: "completed",
      steps: [
        { title: "Working on a step", at },
        { title: "Read attachment", tool: "read_attachment", at },
        { title: "Create issue", tool: "mcp__linear__create_issue", at },
      ],
      answeredAt: at,
      durationMs: 1_000,
      threadLink: null,
      canOpenThread: false,
    })) as unknown as typeof fetch;
  await i18n.changeLanguage("pt-BR");
  try {
    const view = wrap(
      <>
        <SpaceWorkChip agentName="Pixel" channelId="c1" message={answer} />
        <SpaceWorkPanel channelId="c1" />
      </>,
    );
    fireEvent.click(view.getByTestId("space-work-chip"));
    await waitFor(() =>
      expect(view.getByText("Uma etapa do trabalho")).toBeTruthy(),
    );
    const said = view.getByTestId("space-work-panel").textContent ?? "";
    expect(said).not.toContain("read_attachment");
    expect(said).not.toContain("Read attachment");
    expect(said).not.toContain("mcp__");
    expect(said).toContain("Linear");
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("only the person whose turn it is gets Deny and Allow once", () => {
  const approval: SpacePendingApproval = {
    approvalId: "a1",
    messageId: "m4",
    agentId: "pixel",
    ownerUserId: "u2",
    ownerName: "Marina",
    summary: "Waiting for approval from Marina.",
    canDecide: false,
  };
  const other = wrap(
    <SpaceApprovalBar agentName="Pixel" approval={approval} channelId="c1" />,
  );
  expect(other.getByText("Waiting for approval from Marina")).toBeTruthy();
  expect(other.queryByRole("button", { name: "Allow once" })).toBeNull();
  cleanup();
  const owner = wrap(
    <SpaceApprovalBar
      agentName="Pixel"
      approval={{
        ...approval,
        canDecide: true,
        summary: "Pixel quer publicar",
      }}
      channelId="c1"
    />,
  );
  expect(owner.getByRole("button", { name: "Allow once" })).toBeTruthy();
  expect(owner.getByRole("button", { name: "Deny" })).toBeTruthy();
});

test("the handoff brief shows its fields and who receives it", () => {
  const view = wrap(
    <SpaceHandoffBrief
      brief={{
        to: "pixel",
        goal: "Incluir o plano anual.",
        context: "",
        files: ["precos.html"],
        doneWhen: "Capturas conferidas.",
      }}
      toName="Pixel"
    />,
  );
  expect(view.getByText("Handoff to Pixel")).toBeTruthy();
  expect(view.getByText("Incluir o plano anual.")).toBeTruthy();
  expect(view.getByText("precos.html")).toBeTruthy();
  // An empty field is left out rather than drawn as a blank row.
  expect(view.queryByText("Context")).toBeNull();
});
