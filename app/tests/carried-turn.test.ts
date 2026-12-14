import { expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  carriedRun,
  endsOnStep,
  isTurnWork,
  serverCarriesTurn,
  turnAnswered,
  waitsOnPerson,
} from "../src/lib/copilot/carried-turn";

/*
 * A turn the server carries on in a run of its own (#2287, ported from CopilotKit/OpenBot, MIT).
 *
 * The page follows that run, judges the turn by its last run, and reads the conversation's work as
 * working while the server carries it. These are the pure decisions the rest stands on: whether the
 * Bot has answered, whether the work names the person's turn, and which run going is not the one this
 * browser already hears.
 *
 * The upstream's end-to-end browser test (`carried-turn.test.tsx`) is written against a test harness
 * this fork does not have (`bots-api`, `admin-settings-api`); the flow itself is covered by the
 * conversation tests and the chain's browser checks, not by a copy of it here.
 */

const said = (text: string): Message => ({
  id: `m-${text}`,
  role: "assistant",
  content: text,
});
const stepped = (): Message => ({
  id: "m-step",
  role: "tool",
  toolCallId: "call-1",
  content: "done",
});

test("only words after the person's message answer the turn", () => {
  expect(turnAnswered([said("Here is the answer.")])).toBe(true);
  // An empty part list, or one holding only empty text, is not an answer (the #2782 review).
  expect(
    turnAnswered([
      { id: "m-empty", role: "assistant", content: [] } as unknown as Message,
    ]),
  ).toBe(false);
  expect(
    turnAnswered([
      {
        id: "m-blank",
        role: "assistant",
        content: [{ type: "text", text: "  " }],
      } as unknown as Message,
    ]),
  ).toBe(false);
  // A step after the words, or a call the Bot made, is not the answer either.
  expect(turnAnswered([said("Working."), stepped()])).toBe(false);
  expect(
    turnAnswered([
      {
        id: "m-call",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call-1",
            type: "function",
            function: { name: "x", arguments: "{}" },
          },
        ],
      } as unknown as Message,
    ]),
  ).toBe(false);
  expect(endsOnStep([said("Working."), stepped()])).toBe(true);
  expect(endsOnStep([said("Done.")])).toBe(false);
});

test("the conversation's work names the server-carried turn", () => {
  expect(isTurnWork({ kind: "turn" })).toBe(true);
  expect(isTurnWork({ kind: "handoff" })).toBe(false);
  expect(serverCarriesTurn([{ kind: "routine" }, { kind: "turn" }])).toBe(true);
  expect(serverCarriesTurn([{ kind: "handoff" }])).toBe(false);
  expect(serverCarriesTurn(undefined)).toBe(false);
});

test("a run going that this browser is not hearing is the server's next one", async () => {
  const going = (runId: string | null) => async () => ({
    liveness: "live" as const,
    runId,
  });
  expect(await carriedRun("bot", "thread", "run-1", going("run-2"))).toBe(
    "run-2",
  );
  // The run this browser already hears is not a second one to follow.
  expect(await carriedRun("bot", "thread", "run-1", going("run-1"))).toBe(null);
  expect(
    await carriedRun("bot", "thread", null, async () => ({
      liveness: "over" as const,
      runId: null,
    })),
  ).toBe(null);
});

test("a turn waiting on the person is not one to follow", () => {
  const person: Message = { id: "m-person", role: "user", content: "Go." };
  expect(waitsOnPerson({ messages: [person, said("Which one?")] })).toBe(false);
  expect(
    waitsOnPerson({
      messages: [person, said("Which one?")],
      pendingInterrupts: [{}],
    }),
  ).toBe(true);
});
