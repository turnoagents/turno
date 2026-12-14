import { expect, test } from "bun:test";
import type { Message, ToolCall } from "@ag-ui/core";
import { frameFiring } from "@openbot/shared/routine-firing";
import { readToolName } from "@openbot/shared/tool-name";
import { workingStep } from "@/lib/channels/working-step";

const user = (text: string, id = "u1"): Message =>
  ({ id, role: "user", content: text }) as Message;
const assistant = (
  content: string,
  toolCalls?: ToolCall[],
  id = "a1",
): Message =>
  ({
    id,
    role: "assistant",
    content,
    ...(toolCalls ? { toolCalls } : {}),
  }) as Message;
const call = (name: string, id = "call-1", args = "{}"): ToolCall =>
  ({
    id,
    type: "function",
    function: { name, arguments: args },
  }) as ToolCall;
const result = (toolCallId: string, content = "ok"): Message =>
  ({ id: `r-${toolCallId}`, role: "tool", toolCallId, content }) as Message;
const reasoning = (text: string, id = "rs1", name?: string): Message =>
  ({
    id,
    role: "reasoning",
    content: text,
    ...(name ? { name } : {}),
  }) as Message;

test("a tool call without its result is the step, with the tool line's own label", () => {
  const step = workingStep([
    user("abra a página"),
    assistant("", [call("computer_navigate")]),
  ]);
  expect(step).toEqual({
    label: readToolName("computer_navigate", true).label,
    labelIsKey: true,
    actions: 1,
    kind: "tool",
  });
});

test("the last reasoning step's title is the step, in the model's words", () => {
  const step = workingStep([
    user("raciocine"),
    reasoning(
      "Verificando a página\nA fonte foi aberta.\n\nLigando a fonte à resposta\nO cartão 1 aponta para ela.",
    ),
  ]);
  expect(step).toEqual({
    label: "Ligando a fonte à resposta",
    labelIsKey: false,
    actions: 0,
    kind: "reasoning",
  });
});

test("an answer already arriving is Writing, after its tool result", () => {
  const step = workingStep([
    user("responda"),
    assistant("", [call("computer_navigate")]),
    result("call-1"),
    assistant("Pronto, encontrei."),
  ]);
  expect(step).toEqual({
    label: "Writing…",
    labelIsKey: true,
    actions: 1,
    kind: "writing",
  });
});

test("a turn with nothing yet is Thinking, without inventing a step", () => {
  expect(workingStep([user("diga oi")])).toEqual({
    label: "Thinking…",
    labelIsKey: true,
    actions: 0,
    kind: "thinking",
  });
});

test("a previous turn's pending call is not this turn's step", () => {
  const step = workingStep([
    user("primeira pergunta", "u-old"),
    assistant("", [call("computer_navigate", "old-call")], "a-old"),
    user("segunda pergunta", "u-new"),
  ]);
  expect(step).toEqual({
    label: "Thinking…",
    labelIsKey: true,
    actions: 0,
    kind: "thinking",
  });
});

test("no person's turn at all means no band", () => {
  expect(workingStep([assistant("", [call("computer_navigate")])])).toBeNull();
});

test("a routine firing is not a person sending and does not restart the turn", () => {
  const step = workingStep([
    user("pergunta de verdade", "u-real"),
    assistant("", [call("computer_navigate")], "a-real"),
    user(frameFiring("resumo do dia"), "u-firing"),
  ]);
  // The firing is skipped: its arrival does not hide the action the real turn is in.
  expect(step).toEqual({
    label: readToolName("computer_navigate", true).label,
    labelIsKey: true,
    actions: 1,
    kind: "tool",
  });
});

test("another agent's reasoning is not this agent's step", () => {
  const step = workingStep(
    [user("oi"), reasoning("O passo do Bento", "rs-bento", "Bento")],
    "Marta",
  );
  expect(step).toEqual({
    label: "Thinking…",
    labelIsKey: true,
    actions: 0,
    kind: "thinking",
  });
});
