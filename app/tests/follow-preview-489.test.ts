import { expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  carriesOwnWords,
  dropCarriedDuplicates,
  takeBackAttemptLine,
  withFollowingPreview,
} from "@/lib/copilot/follow-preview";
import {
  dropCarriedItems,
  type VisibleChatItem,
} from "../src/components/channels/chat-messages";

function line(id: string, content: string): Message {
  return { content, id, role: "user" } as Message;
}

function item(message: Message): VisibleChatItem {
  return {
    id: message.id,
    kind: "text",
    role: "user",
    text: String(message.content ?? ""),
  };
}

const SOURCES = ["roster", "store", "replay"] as const;

function expectNoCarriedBesideReal(messages: readonly Message[]): void {
  const words = (message: Message) => String(message.content ?? "");
  const reals = messages.filter(
    (message) =>
      message.role === "user" && !message.id.startsWith("following-"),
  );
  for (const carried of messages.filter((message) =>
    message.id.startsWith("following-"),
  )) {
    expect(reals.some((message) => words(message) === words(carried))).toBe(
      false,
    );
  }
}

function permutations<T>(values: readonly T[]): T[][] {
  if (values.length <= 1) return [[...values]];
  return values.flatMap((value, index) =>
    permutations(values.filter((_, at) => at !== index)).map((rest) => [
      value,
      ...rest,
    ]),
  );
}

/**
 * #489 P2: the followed line is exactly one row at every step, in all six orders of the roster,
 * the store and the replay, over 20 rounds. The carried row may be in the list beside the real one;
 * the last visible list is what removes it, and only when the real row is drawn there.
 */
test("the followed line is never missing or doubled, in all six orders, 20 rounds", () => {
  const orders = permutations(SOURCES);
  expect(orders).toHaveLength(6);
  const old = line("old-ok", "ok-velho");
  const local = line("following-1", "nova");
  const real = line("stored-1", "nova");

  for (let round = 0; round < 20; round++) {
    for (const order of orders) {
      let base: Message[] = [old];
      const existedBefore = new Set([old.id]);
      let localNow: Message | null = null;
      let realIn = false;

      for (const source of order) {
        if (source === "roster") {
          localNow = local;
        } else if (!realIn) {
          base = [...base, real];
          realIn = true;
        }
        const shown = dropCarriedDuplicates(
          withFollowingPreview(base, localNow, existedBefore),
        );
        const copies = shown.filter(
          (message) => message.role === "user" && message.content === "nova",
        );
        expect(copies).toHaveLength(1);
        expectNoCarriedBesideReal(shown);
      }
    }
  }
});

/**
 * The order the review asked for: the real line arrives, leaves in a replay and returns. The
 * carried row is the fallback; no frame in the sequence may have zero copies of the line.
 */
test("the line comes back when the real copy leaves in a replay, with no frame missing it", () => {
  const carried = line("following-1", "nova");
  const real = line("stored-1", "nova");
  const frames: Message[][] = [
    [carried],
    [carried, real],
    [carried],
    [carried, real],
  ];
  for (const frame of frames) {
    const drawn = dropCarriedDuplicates(frame);
    expect(
      drawn.filter(
        (message) => message.role === "user" && message.content === "nova",
      ),
    ).toHaveLength(1);
    expectNoCarriedBesideReal(drawn);
  }
});

test("the visible list keeps the carried row when the real row is not drawn", () => {
  const carried = line("following-1", "nova");
  const real = line("stored-1", "nova");
  // The real row arrived but the visibility filter left it out of the drawn list.
  expect(dropCarriedItems([item(carried)]).map((entry) => entry.id)).toEqual([
    "following-1",
  ]);
  // Both are visible: the real one stays and the carried one goes.
  expect(
    dropCarriedItems([item(carried), item(real)]).map((entry) => entry.id),
  ).toEqual(["stored-1"]);
  // The real leaves in a replay: the carried row is still there.
  expect(dropCarriedItems([item(carried)]).map((entry) => entry.id)).toEqual([
    "following-1",
  ]);
});

test("the preview is kept in the list and the last visible list removes it", () => {
  const before = line("before", "old");
  const real = line("real", "Mensagem nova");
  const local = line("following-1", "Mensagem nova");
  const withPreview = withFollowingPreview(
    [before, real],
    local,
    new Set([before.id]),
  );
  expect(withPreview).toContain(local);
  expect(
    dropCarriedDuplicates(withPreview).map((message) => message.id),
  ).toEqual(["before", "real"]);
});

test("two intentional copies of the same words still draw when the store has both", () => {
  const first = line("a", "ok");
  const second = line("b", "ok");
  const carried = line("following-1", "ok");
  const drawn = dropCarriedDuplicates(
    withFollowingPreview([first, second], carried, new Set()),
  );
  expect(drawn.map((message) => message.id)).toEqual(["a", "b"]);
});

test("dropCarriedDuplicates never leaves a carried row beside its real copy", () => {
  const carried = line("following-1", "Mensagem nova");
  const real = line("real", "Mensagem nova");
  expect(
    dropCarriedDuplicates([carried, real]).map((message) => message.id),
  ).toEqual(["real"]);
  expect(
    dropCarriedDuplicates([real, carried]).map((message) => message.id),
  ).toEqual(["real"]);
  expect(dropCarriedDuplicates([carried]).map((message) => message.id)).toEqual(
    ["following-1"],
  );
  expect(dropCarriedDuplicates([real]).map((message) => message.id)).toEqual([
    "real",
  ]);
});

/**
 * The refused attempt takes back only the line it added (#489, round 3). While it was refused, the
 * join handed this screen the other device's message under the real id, replacing the preview the
 * attempt opened with. Filtering by the ids drawn before the run removed that row too and the other
 * person's message disappeared for the rest of the turn.
 */
test("the refused attempt takes back its own line, never the other device's", () => {
  const preview = line("following-992", "Mensagem de A");
  const before = line("before", "antiga");
  const attempt = line("attempt", "Mensagem de B");
  const replayOfA = line("stored-992", "Mensagem de A");
  const after = takeBackAttemptLine([before, replayOfA, attempt], attempt.id);
  expect(after.map((message) => message.id)).toEqual(["before", "stored-992"]);
  // The preview the attempt opened with is a row of its own and stays until the merge drops it.
  expect(
    takeBackAttemptLine([preview, attempt], attempt.id).map(
      (message) => message.id,
    ),
  ).toEqual(["following-992"]);
  // Nothing to take back: the same array comes out, so a caller can compare by identity.
  const kept = [before, replayOfA];
  expect(takeBackAttemptLine(kept, attempt.id)).toBe(kept);
});

/**
 * The refused send's own echo is not a line to carry (#489, the double write). The roster echoes the
 * words of an attempt to the screen that sent it; after the attempt's row is taken back, that echo
 * was carried into the retry's input beside the real row, and the runner stored the line twice.
 */
test("a carried preview that is this send's own words is not carried again", () => {
  expect(
    carriesOwnWords(
      "  Demore  2 segundos e então responda. 993 ",
      "Demore 2 segundos e então responda. 993",
    ),
  ).toBe(true);
  expect(carriesOwnWords("Mensagem de A", "Mensagem de B")).toBe(false);
  // An empty send (attachments only) has no words to match.
  expect(carriesOwnWords("", "")).toBe(false);
  expect(carriesOwnWords("algo", "")).toBe(false);
});
