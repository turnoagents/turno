import { expect, test } from "bun:test";
import { ANSWERING_REACTIONS, REACTIONS, shouldAnswer } from "@/lib/reactions";

/*
 * #481: a 👍 or ✅ on the Bot's last answer is "ok, carry on" and opens one turn.
 *
 * The screen's job is the conversation; the rules are here, so each one can be asked on its own.
 * A false answer is never a lost reaction — the chip is stored either way — it only declines to
 * spend a turn on it. That is why every rule below is written as "silence", not as an error.
 */
const last = { id: "answer-2", role: "assistant" };
const answer = (over: Partial<Parameters<typeof shouldAnswer>[0]> = {}) =>
  shouldAnswer({
    emoji: "👍",
    remove: false,
    messageId: last.id,
    lastMessage: last,
    busy: false,
    waiting: false,
    ...over,
  });

test("only 👍 and ✅ answer, and both do", () => {
  expect(ANSWERING_REACTIONS).toEqual(["👍", "✅"]);
  for (const emoji of ANSWERING_REACTIONS) expect(answer({ emoji })).toBe(true);
  /*
   * The other six are in the picker and are still reactions: a ❤️ on a good answer must not make
   * the Bot say something else. Read from the picker's own list, so a new emoji cannot slip in as
   * an answer without this failing.
   */
  for (const emoji of REACTIONS) {
    if ((ANSWERING_REACTIONS as readonly string[]).includes(emoji)) continue;
    expect(answer({ emoji })).toBe(false);
  }
});

test("taking the reaction back never answers", () => {
  expect(answer({ remove: true })).toBe(false);
});

test("only the last answer answers: an older message or the person's own does not", () => {
  expect(answer({ messageId: "answer-1" })).toBe(false);
  expect(answer({ lastMessage: { id: "person-3", role: "user" } })).toBe(false);
  expect(answer({ lastMessage: null })).toBe(false);
});

test("a turn in progress, or the history replaying, is not a moment to answer", () => {
  expect(answer({ busy: true })).toBe(false);
});

test("a question or an approval waiting on the person is not answered with a turn", () => {
  expect(answer({ waiting: true })).toBe(false);
});

test("all the rules at once: one true case, every other one false", () => {
  const cases: Array<[string, Partial<Parameters<typeof shouldAnswer>[0]>]> = [
    ["the plain case", {}],
    ["another emoji", { emoji: "🔥" }],
    ["taking it back", { remove: true }],
    ["an old message", { messageId: "answer-1" }],
    ["the person's message", { lastMessage: { id: "answer-2", role: "user" } }],
    ["a run in flight", { busy: true }],
    ["waiting on the person", { waiting: true }],
    ["nothing to answer to", { lastMessage: null }],
  ];
  expect(
    cases.filter(([, over]) => answer(over)).map(([name]) => name),
  ).toEqual(["the plain case"]);
});
