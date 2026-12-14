import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import {
  QuestionNotice,
  type WaitingQuestion,
} from "@/components/approvals/question-notice";
import { ToolActivity } from "@/components/channels/tool-activity";
import {
  commandStatus,
  TerminalBlock,
} from "@/components/computer/terminal-block";
import { DecisionCard } from "@/components/decisions/decision-card";
import i18n from "@/i18n";
import { personOutcome } from "@/lib/brand";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});
afterAll(() => GlobalRegistrator.unregister());

const both = async (check: (lang: "en" | "pt") => void | Promise<void>) => {
  await i18n.changeLanguage("en");
  await check("en");
  cleanup();
  await i18n.changeLanguage("pt-BR");
  await check("pt");
};

test("the sentence for a step the person declined is Portuguese in the command's pane (#383 N1)", async () => {
  await both((lang) => {
    expect(personOutcome("You declined it.")).toBe(
      lang === "pt" ? "Você recusou." : "You declined it.",
    );
    // A sentence the catalogue does not know is shown as the computer wrote it.
    expect(personOutcome("Permission denied")).toBe("Permission denied");
  });
});

/**
 * THE HEADER NAMES THE THING; THE BADGE SAYS WHAT BECAME OF IT (#383 N3, revised in #463).
 *
 * The header used to carry the outcome — "Command refused" for a declined or blocked command,
 * "Ran a command" otherwise — so a refused command read "Command refused" with "Blocked" in the
 * badge beside it, and a command the gate refused read "Didn't run" twice, in the header and in the
 * badge. The title is neutral in every state now, and the state is the badge's alone.
 */
test("a command's header names the thing, and the badge says what became of it (#383 N3, #463)", async () => {
  await both((lang) => {
    const title = lang === "pt" ? "Comando" : "Command";
    const cases = [
      {
        state: { declined: true },
        badge: lang === "pt" ? "Recusado" : "Declined",
      },
      {
        state: { refused: true },
        badge: lang === "pt" ? "Bloqueado" : "Blocked",
      },
      {
        state: { failed: true },
        badge: lang === "pt" ? "Não executou" : "Didn't run",
      },
      { state: { exitCode: 0 }, badge: lang === "pt" ? "Saída 0" : "Exit 0" },
    ] as const;
    for (const one of cases) {
      const view = render(
        <TerminalBlock
          command="touch a.txt"
          output="x"
          status={commandStatus({ running: false, ...one.state })}
        />,
      );
      // The heading span, not the whole header: the badge is drawn inside the header row.
      const header = view.container.querySelector("header");
      const heading = header?.querySelector("span.flex-1")?.textContent ?? "";
      expect(heading).toBe(title);
      // Never the outcome as the title: the badge is where it lives.
      for (const outcome of [
        "Executou um comando",
        "Ran a command",
        "Comando recusado",
        "Command refused",
        "Não executou",
        "Didn't run",
      ])
        expect(heading).not.toContain(outcome);
      expect(header?.textContent ?? "").toContain(one.badge);
      view.unmount();
    }
  });
});

test("No is one click, like the first yes, and the first yes is still picked and sent (#383 N10)", () => {
  const onSubmit = mock((_value: string, _text: string) => {});
  const view = render(
    <DecisionCard
      decline={{ value: "deny", label: "Deny", description: "No." }}
      onSubmit={onSubmit}
      options={[
        { value: "allow_once", label: "Allow once" },
        { value: "allow_always", label: "Always allow here" },
      ]}
      title="Run a command"
    />,
  );
  expect(view.queryByRole("radio", { name: "Deny" })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Deny" }));
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit.mock.calls[0]).toEqual(["deny", ""]);
  fireEvent.click(view.getByRole("button", { name: "Allow once" }));
  expect(onSubmit.mock.calls[1]).toEqual(["allow_once", ""]);
});

const question: WaitingQuestion = {
  id: "q1",
  botId: "ledger",
  threadId: "t",
  channelId: "c1",
  question: "Who gets TUR-1?",
  parts: [
    { header: "Owner", question: "Which agent?", options: ["Vega", "Ana"] },
    { header: "Day", question: "Which day?" },
  ],
  createdAt: "2026-11-04T10:00:00Z",
};

test("the question drawer speaks the screen's language: who waits, progress, buttons (#383 N1)", async () => {
  await both((lang) => {
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <QuestionNotice
          avatarSeed="ledger"
          botName="Ledger"
          onAnswered={async () => {}}
          question={question}
        />
      </QueryClientProvider>,
    );
    const text = view.container.textContent ?? "";
    const want =
      lang === "pt"
        ? ["está esperando sua resposta", "Pergunta 1 de 2", "Próximo"]
        : ["is waiting on your answer", "Question 1 of 2", "Next"];
    for (const word of want) expect(text).toContain(word);
    expect(
      view.getByLabelText(
        lang === "pt" ? "Dispensar pergunta" : "Dismiss question",
      ),
    ).toBeTruthy();
    if (lang === "pt")
      for (const english of [
        "waiting on your answer",
        "Question 1 of",
        "Dismiss",
      ])
        expect(text + (view.container.innerHTML ?? "")).not.toContain(english);
  });
});

test("the folded line's issue count follows the language (#383 N1)", async () => {
  const step = (id: string, result: string) => ({
    kind: "tool" as const,
    id,
    toolCall: {
      id,
      type: "function" as const,
      function: { name: "mcp__acme__do_thing", arguments: "{}" },
    },
    result,
  });
  const draw = () =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToolActivity
          active={false}
          group={{
            kind: "tools",
            id: "g",
            steps: [
              step("a", "The vendor reported an error: boom"),
              step("b", "ok"),
            ],
          }}
        />
      </QueryClientProvider>,
    ).container.textContent ?? "";
  await both((lang) => {
    const text = draw();
    expect(text).toContain(lang === "pt" ? "1 problema" : "1 issue");
    expect(text).not.toContain(lang === "pt" ? "1 issue" : "1 problema");
  });
});
