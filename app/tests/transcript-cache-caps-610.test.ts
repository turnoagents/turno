import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  CACHE_MAX_BYTES,
  CACHE_MAX_THREADS,
  cachedBytes,
  cachedRowsToEvict,
  transcriptForCache,
} from "../src/lib/copilot/transcript-cache";

/**
 * The cache has a ceiling (#610 r3): fifty conversations and about five megabytes, oldest out
 * first. The choice is pure, so the eviction can be tested without a browser.
 */

const row = (index: number, bytes = 1_000) => ({
  threadId: `t-${index}`,
  savedAt: 1_000 + index,
  bytes,
});

describe("the transcript cache's ceiling", () => {
  test("drops the oldest conversations past fifty", () => {
    const evicted = cachedRowsToEvict(
      Array.from({ length: 60 }, (_, index) => row(index)),
    );
    expect(evicted).toEqual(
      Array.from({ length: 10 }, (_, index) => `t-${index}`),
    );
  });

  test("drops the oldest until the byte budget fits", () => {
    const megabyte = 1024 * 1024;
    const evicted = cachedRowsToEvict(
      Array.from({ length: 6 }, (_, index) => row(index, megabyte)),
    );
    expect(evicted).toEqual(["t-0"]);
    expect(CACHE_MAX_BYTES).toBe(5 * megabyte);
  });

  test("keeps everything under both limits, and the newest is the last to go", () => {
    expect(
      cachedRowsToEvict(Array.from({ length: 3 }, (_, i) => row(i))),
    ).toEqual([]);
    // One row over the byte budget and nothing else: the row itself goes, so the next save starts
    // clean instead of leaving an oversized record that every opening would read.
    expect(
      cachedRowsToEvict([row(0, CACHE_MAX_BYTES + 1)], {
        maxBytes: CACHE_MAX_BYTES,
      }),
    ).toEqual(["t-0"]);
    expect(CACHE_MAX_THREADS).toBe(50);
  });

  test("the size is the serialized transcript, not the message count", () => {
    const short: Message = { id: "a", role: "user", content: "oi" };
    const long: Message = { id: "b", role: "user", content: "x".repeat(2_000) };
    const one = cachedBytes(transcriptForCache([short]));
    const two = cachedBytes(transcriptForCache([short, long]));
    expect(one).toBeGreaterThan(0);
    expect(two).toBeGreaterThan(one + 1_000);
  });
});
