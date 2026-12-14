import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { SubtaskStep } from "@/components/channels/subtask-step";
import type { StepDetails } from "@/components/channels/tool-activity";
import { ToolLine } from "@/components/channels/tool-line";
import i18n from "@/i18n";
import ptBR from "@/i18n/locales/pt-BR.json";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});
afterAll(() => GlobalRegistrator.unregister());

const line = (props: Record<string, unknown>) =>
  render(<ToolLine label="Created a card" {...props} />).container.textContent;

test("a blocked step names the action in the person's language (#376 D23)", async () => {
  await i18n.changeLanguage("pt-BR");
  expect(line({ refused: true, attempted: "Create a card" })).toBe(
    "Bloqueado: Criar um cartão",
  );
  await i18n.changeLanguage("en");
  expect(line({ refused: true, attempted: "Create a card" })).toBe(
    "Blocked: Create a card",
  );
});

test("an action named in lower case still starts the blocked line with a capital", async () => {
  await i18n.changeLanguage("pt-BR");
  expect(line({ refused: true, attempted: "record a follow-up" })).toBe(
    "Bloqueado: Registrar um acompanhamento",
  );
  await i18n.changeLanguage("en");
  expect(line({ refused: true, attempted: "record a follow-up" })).toBe(
    "Blocked: Record a follow-up",
  );
});

test("every state of the line is Portuguese on a Portuguese screen, and unchanged in English", async () => {
  const states: [Record<string, unknown>, string, string][] = [
    [
      { failed: true },
      "Created a card, didn't work",
      "Criou um cartão, não funcionou",
    ],
    [
      { stopped: true },
      "Created a card, not completed",
      "Criou um cartão, não concluído",
    ],
    [
      { notYet: true },
      "Created a card, not done yet",
      "Criou um cartão, ainda não feito",
    ],
    [
      { byYou: true },
      "Created a card, done by you",
      "Criou um cartão, feito por você",
    ],
    [{}, "Created a card", "Criou um cartão"],
  ];
  for (const [props, en, pt] of states) {
    await i18n.changeLanguage("en");
    expect(line(props)).toBe(en);
    cleanup();
    await i18n.changeLanguage("pt-BR");
    expect(line(props)).toBe(pt);
    cleanup();
  }
});

const subtask = (over: Partial<StepDetails>): StepDetails => ({
  id: "s1",
  kind: "subtask",
  label: "Subagent",
  pending: false,
  failed: false,
  refused: false,
  pages: 0,
  inputs: [],
  subtask: { toolCallId: "s1", result: null },
  ...over,
});
function drawSubtask(step: StepDetails) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ul>
        <SubtaskStep active={false} step={step} />
      </ul>
    </QueryClientProvider>,
  ).container.textContent;
}

test("a subtask's status words follow the language (#376 D23)", async () => {
  const cases: [Partial<StepDetails>, string, string][] = [
    [{ pending: true }, "Not completed", "Não concluído"],
    [{ refused: true }, "Blocked", "Bloqueado"],
    [{ failed: true }, "Didn't finish", "Não terminou"],
  ];
  for (const [over, en, pt] of cases) {
    await i18n.changeLanguage("en");
    expect(drawSubtask(subtask(over))).toContain(en);
    cleanup();
    await i18n.changeLanguage("pt-BR");
    const drawn = drawSubtask(subtask(over));
    expect(drawn).toContain(pt);
    expect(drawn).toContain("Subagente");
    expect(drawn).not.toContain(en === "Blocked" ? "Blocked" : en);
    cleanup();
  }
});

test("every name a step can wear has a Portuguese sentence in the catalogue", () => {
  const source = readFileSync(
    new URL("../../shared/tool-name.ts", import.meta.url),
    "utf8",
  );
  const names = new Set(
    [...source.matchAll(/(?:running|done|attempted|label):\s*"([^"]+)"/g)].map(
      (match) => match[1] ?? "",
    ),
  );
  const missing = [...names].filter((name) => !(name in ptBR));
  expect(missing).toEqual([]);
});

test("a finished subtask counts its steps with the right plural, in both languages", async () => {
  const done = (steps: number) =>
    subtask({
      subtask: {
        toolCallId: "s1",
        result: { answer: "ok", threadId: "t", steps },
      },
    });
  for (const [steps, en, pt] of [
    [1, "1 step", "1 etapa"],
    [3, "3 steps", "3 etapas"],
  ] as const) {
    await i18n.changeLanguage("en");
    expect(drawSubtask(done(steps))).toContain(en);
    cleanup();
    await i18n.changeLanguage("pt-BR");
    expect(drawSubtask(done(steps))).toContain(pt);
    cleanup();
  }
});
