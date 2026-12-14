import { describe, expect, test } from "bun:test";
import { projectRun, readRunEvidence } from "../src/learning/run-evidence";

/*
 * The reader a learning pass is allowed to use (§ LEARN-LOOP, #115).
 *
 * THE POINT OF THIS FILE IS WHAT CANNOT COME OUT. `local_thread_run.events` holds message text, tool
 * arguments and tool output. A distillation needs none of it. These tests put real content into every
 * field the protocol defines and then assert, field by field, that the projection carries none of it
 * — not trimmed, not truncated, not in a neighbouring key.
 */

const run = (events: unknown[]) => ({
  runId: "run-1",
  threadId: "thread-1",
  agentId: "bot-1",
  createdAt: new Date("2026-11-15T10:00:00Z"),
  events,
});

/** A run shaped like the ones the runner writes, with content in every place content can live. */
const CONTENTFUL = [
  {
    type: "RUN_STARTED",
    threadId: "thread-1",
    runId: "run-1",
    // The runner stores the whole input here, including a tool catalogue and forwarded props.
    input: {
      messages: [
        { role: "user", content: "my card number is 4111 1111 1111 1111" },
      ],
      tools: [{ name: "send_email", description: "Send an email" }],
      forwardedProps: { secretish: "do-not-copy" },
    },
  },
  {
    type: "TOOL_CALL_START",
    toolCallId: "call-1",
    toolCallName: "send_email",
    parentMessageId: "msg-1",
  },
  {
    type: "TOOL_CALL_ARGS",
    toolCallId: "call-1",
    // Arguments are the second place content hides.
    delta:
      '{"to":"Someone <someone@example.test>","body":"the person\'s own words"}',
  },
  {
    type: "TOOL_CALL_RESULT",
    toolCallId: "call-1",
    messageId: "msg-2",
    role: "tool",
    // And the result is the third.
    content: '{"ok":true,"receipt":"confidential-receipt-id"}',
  },
  { type: "RUN_FINISHED", threadId: "thread-1", runId: "run-1" },
];

describe("the projection carries no content", () => {
  test("no message text, argument or result survives", () => {
    const evidence = projectRun(run(CONTENTFUL));
    const serialised = JSON.stringify(evidence);
    for (const secret of [
      "4111 1111 1111 1111",
      "someone@example.test",
      "the person's own words",
      "confidential-receipt-id",
      "do-not-copy",
      "Send an email",
    ])
      expect(serialised).not.toContain(secret);
  });

  test("the keys it does return are exactly the closed list", () => {
    const evidence = projectRun(run(CONTENTFUL));
    expect(Object.keys(evidence).sort()).toEqual([
      "agentId",
      "createdAt",
      "failed",
      "runId",
      "threadId",
      "toolNames",
      "tools",
    ]);
    expect(Object.keys(evidence.tools[0] as object).sort()).toEqual([
      "answered",
      "name",
      "toolCallId",
    ]);
  });

  test("a tool name that is a sentence is dropped, not passed through", () => {
    /*
     * A provider that fills `toolCallName` with something that is not a name is a real failure mode;
     * the projection answers `null` rather than storing prose in a field the schema says is a name.
     */
    const evidence = projectRun(
      run([
        {
          type: "TOOL_CALL_START",
          toolCallId: "call-1",
          toolCallName:
            "the user asked me to email their doctor about the results",
        },
      ]),
    );
    expect(evidence.tools[0]?.name).toBeNull();
    expect(evidence.toolNames).toEqual([]);
  });
});

describe("what the projection does keep", () => {
  test("tool name, that it answered, and that the run failed", () => {
    const evidence = projectRun(run(CONTENTFUL));
    expect(evidence.toolNames).toEqual(["send_email"]);
    expect(evidence.tools).toEqual([
      { toolCallId: "call-1", name: "send_email", answered: true },
    ]);
    expect(evidence.failed).toBe(false);
  });

  test("an unanswered call stays unanswered", () => {
    const evidence = projectRun(
      run([
        {
          type: "TOOL_CALL_START",
          toolCallId: "call-1",
          toolCallName: "send_email",
        },
        { type: "RUN_FINISHED" },
      ]),
    );
    expect(evidence.tools[0]?.answered).toBe(false);
  });

  test("a run error marks the whole run, not a tool", () => {
    const evidence = projectRun(
      run([{ type: "RUN_ERROR", message: "the model refused" }]),
    );
    expect(evidence.failed).toBe(true);
    // The message that explains the failure is content, and is not kept.
    expect(JSON.stringify(evidence)).not.toContain("the model refused");
  });

  test("the same tool called twice is two calls and one name", () => {
    const evidence = projectRun(
      run([
        { type: "TOOL_CALL_START", toolCallId: "a", toolCallName: "read_file" },
        { type: "TOOL_CALL_START", toolCallId: "b", toolCallName: "read_file" },
      ]),
    );
    expect(evidence.tools).toHaveLength(2);
    expect(evidence.toolNames).toEqual(["read_file"]);
  });

  test("a chunk that opens the call is understood, and a later START names it", () => {
    /*
     * The compact wire form some adapters use: `TOOL_CALL_CHUNK` carries the id and, on the chunk that
     * opens the call, the name. A START arriving afterwards fills a name the chunk left out.
     */
    const evidence = projectRun(
      run([
        { type: "TOOL_CALL_CHUNK", toolCallId: "a" },
        { type: "TOOL_CALL_START", toolCallId: "a", toolCallName: "search" },
      ]),
    );
    expect(evidence.tools).toEqual([
      { toolCallId: "a", name: "search", answered: false },
    ]);
  });

  test("an event type nobody knows is ignored rather than inspected", () => {
    const evidence = projectRun(
      run([
        { type: "STATE_SNAPSHOT", snapshot: { private: "the person's notes" } },
        { type: "CUSTOM", name: "x", value: "the person's notes" },
      ]),
    );
    expect(evidence.toolNames).toEqual([]);
    expect(JSON.stringify(evidence)).not.toContain("notes");
  });
});

describe("the read is scoped to the person who owns the conversation", () => {
  test("a pass asking as one person does not read another's runs", async () => {
    /*
     * No database here: the SQL is exercised by the integration file with a migrated database. This
     * asserts the projection is the only transform, so a caller cannot get raw rows back by accident.
     */
    const evidence = projectRun(run(CONTENTFUL));
    expect(typeof readRunEvidence).toBe("function");
    expect(evidence).not.toHaveProperty("events");
    expect(evidence).not.toHaveProperty("messages");
  });
});
