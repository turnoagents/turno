import { expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { turnDidWork } from "@/lib/channels/turn-did-work";

/*
 * FOUND IN DOGFOODING: an agent looked up HubSpot deals for five minutes and then failed, and the
 * same message came back ready to send. Sent again, the whole request runs from the start and
 * repeats what already ran, writes included.
 *
 * Ported from the upstream's test for `turn-did-work.ts` (#1782).
 */

const before = new Set(["m1"]);

test("a turn that never got going did no work", () => {
  expect(
    turnDidWork([{ id: "m1", role: "user", content: "Look up deals" }], before),
  ).toBe(false);
});

test("an answer said is work", () => {
  expect(
    turnDidWork(
      [
        { id: "m1", role: "user", content: "Look up deals" },
        { id: "m2", role: "assistant", content: "I found three." },
      ],
      before,
    ),
  ).toBe(true);
});

test("a call made is work, even with nothing said around it", () => {
  expect(
    turnDidWork(
      [
        { id: "m1", role: "user", content: "Look up deals" },
        {
          id: "m2",
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "c1",
              type: "function",
              function: { name: "search_deals", arguments: "{}" },
            },
          ],
        },
      ] as Message[],
      before,
    ),
  ).toBe(true);
});

test("a tool result is work", () => {
  expect(
    turnDidWork(
      [
        { id: "m1", role: "user", content: "Look up deals" },
        { id: "m2", role: "tool", toolCallId: "c1", content: "three deals" },
      ] as Message[],
      before,
    ),
  ).toBe(true);
});

test("an empty assistant turn is not work", () => {
  expect(
    turnDidWork(
      [
        { id: "m1", role: "user", content: "Look up deals" },
        { id: "m2", role: "assistant", content: "   " },
      ],
      before,
    ),
  ).toBe(false);
});
