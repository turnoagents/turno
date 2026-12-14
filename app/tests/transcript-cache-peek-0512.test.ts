import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  peekCachedTranscript,
  saveCachedTranscript,
} from "../src/lib/copilot/transcript-cache";

/**
 * Going back to a conversation paints its kept tail on the first frame (CEO, 05/12).
 *
 * The asynchronous read resolved after the first paint, so the loading placeholder showed for two
 * or three frames between the click and the conversation. The session copy is read synchronously.
 */
const lines: Message[] = [
  { id: "u1", role: "user", content: "oi" },
  { id: "a1", role: "assistant", content: "olá" },
];

describe("peekCachedTranscript", () => {
  test("returns what this session saved, without waiting", async () => {
    await saveCachedTranscript("thread-peek-1", "user-1", lines);
    expect(peekCachedTranscript("thread-peek-1", "user-1")?.messages).toEqual(
      lines,
    );
    expect(peekCachedTranscript("thread-peek-1", "")?.messages).toEqual(lines);
  });

  test("never shows another account's copy", async () => {
    await saveCachedTranscript("thread-peek-2", "user-1", lines);
    expect(peekCachedTranscript("thread-peek-2", "user-2")).toBeNull();
  });

  test("nothing saved is nothing to paint", () => {
    expect(peekCachedTranscript("thread-peek-none", "user-1")).toBeNull();
  });
});
