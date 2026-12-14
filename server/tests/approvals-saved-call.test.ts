import { describe, expect, test } from "bun:test";
import { savedToolCall } from "../src/approvals/wiring";

// What the browser asks to run: the Bot's click, as the live stream delivered it whole.
const snapshot = {
  toolCallId: "call_trzjXH0dFVyoivzeFqY2kn4D",
  toolName: "computer_click",
  args: { ref: "f2e94", snapshotId: 7 },
};

/** The conversation as Intelligence returns it, holding the click with these saved arguments. */
const conversation = (args: string | null, answered = false) =>
  ({
    messages: [
      ...(args === null
        ? []
        : [
            {
              id: "1941c748-b06c-4cf6-89f0-a8904e89b22c",
              role: "assistant",
              toolCalls: [
                { id: snapshot.toolCallId, name: "computer_click", args },
              ],
            },
          ]),
      ...(answered
        ? [{ id: "result", role: "tool", toolCallId: snapshot.toolCallId }]
        : []),
    ],
  }) as never;

/** Each read returns the next saved state, then keeps returning the last. */
const reads = (...states: never[]) => {
  let index = 0;
  return async () => states[Math.min(index++, states.length - 1)]!;
};
const noWait = { sleep: async () => {} };

describe("the saved copy of a call the browser is about to run", () => {
  test("a call read while its arguments are still being saved is waited for, not refused", async () => {
    // Intelligence saves a call's arguments delta by delta, behind the stream: a read can land
    // after the call starts and before its arguments end. The first reads here are what run 112
    // of the Kite demo held part-way through: half the JSON, then all of it but the last key.
    const saved = await savedToolCall(
      reads(
        conversation('{"ref":"f2e'),
        conversation('{"ref":"f2e94"}'),
        conversation('{"ref":"f2e94","snapshotId":7}'),
      ),
      snapshot,
      noWait,
    );
    expect(saved).toEqual({ matches: true, answered: false });
  });

  test("a call that never appears, or never matches, is still refused once the wait runs out", async () => {
    expect(
      await savedToolCall(reads(conversation(null)), snapshot, noWait),
    ).toMatchObject({ matches: false });
    expect(
      await savedToolCall(
        reads(conversation('{"ref":"e12","snapshotId":7}')),
        snapshot,
        noWait,
      ),
    ).toMatchObject({ matches: false });
    expect(
      await savedToolCall(reads(conversation('{"ref":"f2e')), snapshot, noWait),
    ).toMatchObject({ matches: false });
  });

  test("a call saved in the local store's AG-UI shape (function.name, function.arguments) matches", async () => {
    // The local store keeps the streamed call as the AG-UI message does, not as Intelligence does.
    // Before this, every browser-run tool in a personal chat was refused as "not saved".
    const agUi = {
      messages: [
        {
          id: "27c84478-e281-43c8-8945-02ebfcdb6685",
          role: "assistant",
          toolCalls: [
            {
              id: snapshot.toolCallId,
              type: "function",
              function: {
                name: "computer_click",
                arguments: '{"ref":"f2e94","snapshotId":7}',
              },
            },
          ],
        },
      ],
    } as never;
    expect(await savedToolCall(reads(agUi), snapshot, noWait)).toEqual({
      matches: true,
      answered: false,
    });
    const otherArgs = {
      messages: [
        {
          id: "27c84478-e281-43c8-8945-02ebfcdb6685",
          role: "assistant",
          toolCalls: [
            {
              id: snapshot.toolCallId,
              type: "function",
              function: { name: "computer_click", arguments: '{"ref":"e12"}' },
            },
          ],
        },
      ],
    } as never;
    expect(
      await savedToolCall(reads(otherArgs), snapshot, noWait),
    ).toMatchObject({ matches: false });
  });

  test("a call that already has a result is reported as answered", async () => {
    expect(
      await savedToolCall(
        reads(conversation('{"ref":"f2e94","snapshotId":7}', true)),
        snapshot,
        noWait,
      ),
    ).toEqual({ matches: true, answered: true });
  });
});

test("reused identical calls are checked by run, even when decisions are out of order", async () => {
  const oldCall = {
    id: "old",
    role: "assistant",
    toolCalls: [
      {
        id: snapshot.toolCallId,
        name: snapshot.toolName,
        args: JSON.stringify(snapshot.args),
      },
    ],
  };
  const newAlias = `${snapshot.toolCallId}~rrun-2`;
  const newCall = {
    id: "new",
    role: "assistant",
    toolCalls: [
      {
        id: newAlias,
        name: snapshot.toolName,
        args: JSON.stringify(snapshot.args),
      },
    ],
  };
  const events = [
    { type: "RUN_STARTED", runId: "run-1" },
    {
      type: "TOOL_CALL_START",
      toolCallId: snapshot.toolCallId,
      parentMessageId: "old",
    },
    { type: "RUN_STARTED", runId: "run-2" },
    {
      type: "TOOL_CALL_START",
      toolCallId: snapshot.toolCallId,
      parentMessageId: "new",
    },
  ];
  const wait = { ...noWait, readEvents: async () => ({ events }) };
  const secondAnswered = {
    messages: [
      oldCall,
      newCall,
      { id: "new-result", role: "tool", toolCallId: newAlias },
    ],
  } as never;
  expect(
    await savedToolCall(
      reads(secondAnswered),
      { ...snapshot, runId: "run-2" },
      wait,
    ),
  ).toEqual({ matches: true, answered: true });
  expect(
    await savedToolCall(
      reads(secondAnswered),
      { ...snapshot, runId: "run-1" },
      wait,
    ),
  ).toEqual({ matches: true, answered: false });
  const firstAnswered = {
    messages: [
      oldCall,
      { id: "old-result", role: "tool", toolCallId: snapshot.toolCallId },
      newCall,
    ],
  } as never;
  expect(
    await savedToolCall(
      reads(firstAnswered),
      { ...snapshot, runId: "run-2" },
      wait,
    ),
  ).toEqual({ matches: true, answered: false });
  expect(
    await savedToolCall(
      reads(firstAnswered),
      { ...snapshot, runId: "run-3" },
      wait,
    ),
  ).toEqual({ matches: false, answered: false });
});

test("a continuation that only answers the provider's ID lands on the approved run", async () => {
  // The resumed turn emits TOOL_CALL_RESULT with the provider's id and nothing else. The journal
  // still holds both runs, so the answer belongs to the run the person decided, not the first use.
  const first = { type: "RUN_STARTED", runId: "run-1" };
  const second = { type: "RUN_STARTED", runId: "run-2" };
  const started = (run: string) => ({
    type: "TOOL_CALL_START",
    toolCallId: snapshot.toolCallId,
    parentMessageId: `a-${run}`,
  });
  const events = [first, started("run-1"), second, started("run-2")];
  const alias = `${snapshot.toolCallId}~rrun-2`;
  const saved = {
    messages: [
      {
        id: "a-run-1",
        role: "assistant",
        toolCalls: [
          {
            id: snapshot.toolCallId,
            name: snapshot.toolName,
            args: JSON.stringify(snapshot.args),
          },
        ],
      },
      {
        id: "a-run-2",
        role: "assistant",
        toolCalls: [
          {
            id: alias,
            name: snapshot.toolName,
            args: JSON.stringify(snapshot.args),
          },
        ],
      },
      { id: "result", role: "tool", toolCallId: alias },
    ],
  } as never;
  const wait = { ...noWait, readEvents: async () => ({ events }) };
  expect(
    await savedToolCall(reads(saved), { ...snapshot, runId: "run-2" }, wait),
  ).toEqual({ matches: true, answered: true });
  // The new call is not answered by the older run's row.
  const onlyFirst = {
    messages: [
      {
        id: "a-run-1",
        role: "assistant",
        toolCalls: [
          {
            id: snapshot.toolCallId,
            name: snapshot.toolName,
            args: JSON.stringify(snapshot.args),
          },
        ],
      },
      {
        id: "a-run-2",
        role: "assistant",
        toolCalls: [
          {
            id: alias,
            name: snapshot.toolName,
            args: JSON.stringify(snapshot.args),
          },
        ],
      },
      { id: "old-result", role: "tool", toolCallId: snapshot.toolCallId },
    ],
  } as never;
  expect(
    await savedToolCall(
      reads(onlyFirst),
      { ...snapshot, runId: "run-2" },
      wait,
    ),
  ).toEqual({ matches: true, answered: false });
});

test("a provider id that merely contains the marker is its own call", async () => {
  const raw = "provider~rnot-an-alias";
  const events = [
    { type: "RUN_STARTED", runId: "run-1" },
    { type: "TOOL_CALL_START", toolCallId: raw, parentMessageId: "a1" },
  ];
  const saved = {
    messages: [
      {
        id: "a1",
        role: "assistant",
        toolCalls: [
          {
            id: raw,
            name: snapshot.toolName,
            args: JSON.stringify(snapshot.args),
          },
        ],
      },
    ],
  } as never;
  expect(
    await savedToolCall(
      reads(saved),
      { ...snapshot, toolCallId: raw, runId: "run-1" },
      { ...noWait, readEvents: async () => ({ events }) },
    ),
  ).toEqual({ matches: true, answered: false });
});
