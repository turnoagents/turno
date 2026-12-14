import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  forgetTurnStart,
  rememberTurnStart,
  restoredTurnStart,
} from "@/lib/channels/turn-start";

/**
 * The clock across leaving and coming back (#454 C).
 *
 * The turn outlives the screen; the start is this tab's own memory, tied to the person's message.
 * A different message is a different turn, and a clock that started before it would be a lie.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  sessionStorage.clear();
});
afterAll(() => {
  GlobalRegistrator.unregister();
});

test("the same person's message restores the start this tab remembered", () => {
  rememberTurnStart("channel-1", 1_000, "message-1", "turn-1");

  expect(
    restoredTurnStart("channel-1", {
      messageId: "message-1",
      activeTurnIds: [],
    }),
  ).toBe(1_000);
});

test("a newer person's message is a different turn and gets no start", () => {
  rememberTurnStart("channel-1", 1_000, "message-1", "turn-1");

  expect(
    restoredTurnStart("channel-1", {
      messageId: "message-2",
      activeTurnIds: [],
    }),
  ).toBeNull();
});

test("another channel has no start of its own", () => {
  rememberTurnStart("channel-1", 1_000, "message-1", "turn-1");

  expect(
    restoredTurnStart("channel-2", {
      messageId: "message-1",
      activeTurnIds: [],
    }),
  ).toBeNull();
});

test("the turn ending forgets it", () => {
  rememberTurnStart("channel-1", 1_000, "message-1", "turn-1");
  forgetTurnStart("channel-1", "turn-1");

  expect(
    restoredTurnStart("channel-1", {
      messageId: "message-1",
      activeTurnIds: [],
    }),
  ).toBeNull();
});

test("malformed, empty and future entries are refused instead of drawn", () => {
  expect(restoredTurnStart("channel-1", { messageId: null })).toBeNull();
  sessionStorage.setItem("openbot.turn-start.channel-1", "{not json");
  expect(
    restoredTurnStart("channel-1", {
      messageId: "message-1",
      activeTurnIds: [],
    }),
  ).toBeNull();
  sessionStorage.setItem(
    "openbot.turn-start.channel-1",
    JSON.stringify({ startedAt: Date.now() + 60_000, messageId: "message-1" }),
  );
  expect(
    restoredTurnStart("channel-1", {
      messageId: "message-1",
      activeTurnIds: [],
    }),
  ).toBeNull();
});

test("a message with no id is never stored", () => {
  rememberTurnStart("channel-1", 1_000, null, null);

  expect(restoredTurnStart("channel-1", { messageId: null })).toBeNull();
  expect(sessionStorage.getItem("openbot.turn-start.channel-1")).toBeNull();
});

test("the live turn id proves the start even when the message id was replaced", () => {
  rememberTurnStart("channel-1", 2_000, "client-message", "turn-1");

  expect(
    restoredTurnStart("channel-1", {
      messageId: "server-message",
      activeTurnIds: ["turn-1"],
    }),
  ).toBe(2_000);
  expect(
    restoredTurnStart("channel-1", {
      messageId: "server-message",
      activeTurnIds: ["turn-2"],
    }),
  ).toBeNull();
});

test("an older turn's forget does not clear a newer turn's clock", () => {
  rememberTurnStart("channel-1", 3_000, "message-2", "turn-2");
  forgetTurnStart("channel-1", "turn-1");

  expect(
    restoredTurnStart("channel-1", {
      messageId: "message-2",
      activeTurnIds: ["turn-2"],
    }),
  ).toBe(3_000);
  forgetTurnStart("channel-1", "turn-2");
  expect(
    restoredTurnStart("channel-1", {
      messageId: "message-2",
      activeTurnIds: ["turn-2"],
    }),
  ).toBeNull();
});
