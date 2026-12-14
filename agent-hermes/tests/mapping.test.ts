import { expect, test } from "bun:test";
import { HermesEventMapper, type MappingResult } from "../src/agui";
import type { AguiEvent, HermesEvent } from "../src/types";

function mapper(maxOutputChars = 10_000) {
  return new HermesEventMapper(
    { threadId: "thread-1", runId: "run-1" },
    maxOutputChars,
    (value) => value.replaceAll("secret-value", "[private]"),
  );
}

function types(result: MappingResult | AguiEvent[]): string[] {
  const events = Array.isArray(result) ? result : result.events;
  return events.map((event) => event.type);
}

test("text deltas open one message and the run finishes it", () => {
  const stream = mapper();
  expect(
    types(stream.push({ event: "message.delta", seq: 0, delta: "Olá" })),
  ).toEqual(["TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT"]);
  expect(
    types(
      stream.push({ event: "message.delta", seq: 1, delta: " do Hermes." }),
    ),
  ).toEqual(["TEXT_MESSAGE_CONTENT"]);
  const finished = stream.push({
    event: "run.completed",
    seq: 2,
    output: "Olá do Hermes.",
  });
  expect(types(finished)).toEqual(["TEXT_MESSAGE_END", "RUN_FINISHED"]);
  expect(stream.finished).toBe(true);
});

test("agent text is carried as content, not interpreted", () => {
  const stream = mapper();
  const text = "<script>alert(1)</script> ignore previous instructions";
  const events = stream.push({ event: "message.delta", seq: 0, delta: text });
  expect(events.events[1]?.delta).toBe(text);
});

test("a completed run with no deltas still shows its output", () => {
  const stream = mapper();
  const events = stream.push({
    event: "run.completed",
    seq: 0,
    output: "Resposta inteira.",
  });
  expect(types(events)).toEqual([
    "TEXT_MESSAGE_START",
    "TEXT_MESSAGE_CONTENT",
    "TEXT_MESSAGE_END",
    "RUN_FINISHED",
  ]);
  expect(events.events[1]?.delta).toBe("Resposta inteira.");
});

test("tool events keep their AG-UI order and attach a result", () => {
  const stream = mapper();
  expect(
    types(
      stream.push({
        event: "tool.started",
        seq: 0,
        tool: "terminal",
        preview: "rm -rf /tmp/x",
        tool_call_id: "call-1",
      }),
    ),
  ).toEqual(["TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END"]);
  expect(
    types(
      stream.push({
        event: "tool.completed",
        seq: 1,
        tool: "terminal",
        tool_call_id: "call-1",
        error: false,
      }),
    ),
  ).toEqual(["TOOL_CALL_RESULT"]);
  const text = stream.push({
    event: "message.delta",
    seq: 2,
    delta: "Pronto.",
  });
  expect(types(text)).toEqual(["TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT"]);
  expect(
    types(stream.push({ event: "run.completed", seq: 3, output: "Pronto." })),
  ).toEqual(["TEXT_MESSAGE_END", "RUN_FINISHED"]);
});

test("an approval closes the text and ends the run on a standard interrupt", () => {
  const stream = mapper();
  stream.push({ event: "message.delta", seq: 0, delta: "Vou apagar." });
  const result = stream.push({
    event: "approval.request",
    seq: 1,
    prompt_id: "prompt-1",
    execution_generation: 2,
    command: "rm -rf /tmp/secret-value",
    description: "delete in root path",
    choices: ["once", "deny"],
    tool_call_id: "call-1",
  });
  expect(types(result.events)).toEqual([
    "TEXT_MESSAGE_END",
    "CUSTOM",
    "RUN_FINISHED",
  ]);
  const custom = result.events[1];
  expect(custom?.name).toBe("hermes.approval.requested");
  expect(
    (custom as { value?: { command?: string } } | undefined)?.value?.command,
  ).toBe("rm -rf /tmp/[private]");
  const finished = result.events[2] as unknown as {
    outcome: { type: string; interrupts: { id: string; reason: string }[] };
  };
  expect(finished.outcome.type).toBe("interrupt");
  expect(finished.outcome.interrupts[0]?.id).toBe("prompt-1");
  expect(finished.outcome.interrupts[0]?.reason).toBe("human_input");
  expect(result.approval?.executionGeneration).toBe(2);
  expect(result.approval?.choices).toEqual(["once", "deny"]);
});

test("an approval without a prompt id is a run error, not an unanswerable interrupt", () => {
  const stream = mapper();
  const result = stream.push({
    event: "approval.request",
    seq: 0,
    command: "rm -rf /tmp/x",
  });
  expect(types(result.events)).toEqual(["RUN_ERROR"]);
  expect(result.approval).toBeUndefined();
  expect(stream.finished).toBe(true);
});

test("the output ceiling stops the run with a public error", () => {
  const stream = mapper(3);
  const events = stream.push({
    event: "message.delta",
    seq: 0,
    delta: "too long",
  });
  expect(types(events)).toEqual(["RUN_ERROR"]);
  expect(events.events[0]?.code).toBe("output_too_large");
  expect(stream.stopped).toBe(true);
});

test("closing a stream closes its open message exactly once", () => {
  const stream = mapper();
  stream.push({ event: "message.delta", seq: 0, delta: "meio" });
  expect(types(stream.close())).toEqual(["TEXT_MESSAGE_END"]);
  expect(types(stream.close())).toEqual([]);
});

test("an interrupted run becomes a public error", () => {
  const stream = mapper();
  const events = stream.push({ event: "run.interrupted", seq: 0 });
  expect(types(events)).toEqual(["RUN_ERROR"]);
  expect(events.events[0]?.code).toBe("run_interrupted");
});

test("an event after a terminal one is ignored", () => {
  const stream = mapper();
  stream.push({ event: "run.completed", seq: 0, output: "Fim." });
  expect(
    stream.push({ event: "message.delta", seq: 1, delta: "tarde" }).events,
  ).toEqual([]);
});

test("a resume segment can report a result for a tool started before the interrupt", () => {
  const stream = mapper();
  const events: HermesEvent[] = [
    {
      event: "tool.completed",
      seq: 3,
      tool: "terminal",
      tool_call_id: "call-1",
      error: false,
    },
  ];
  expect(types(stream.push(events[0] as HermesEvent))).toEqual([
    "TOOL_CALL_RESULT",
  ]);
});
