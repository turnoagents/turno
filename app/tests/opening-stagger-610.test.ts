import { describe, expect, test } from "bun:test";
import {
  openingStagger,
  openingStaggerFor,
} from "../src/components/channels/chat-transcript";

/**
 * The opening stagger, and when it does not run (#610 r3).
 *
 * A cold open may make its newest rows arrive one after another; a conversation the cache already
 * painted must not, or the newest line stays hidden for another ~240 ms on a warm open.
 */

const ids = Array.from({ length: 10 }, (_, index) => `row-${index}`);

describe("the opening stagger", () => {
  test("delays only the eight newest rows, oldest of them first", () => {
    const delays = openingStagger(ids);
    expect(delays.size).toBe(8);
    expect(delays.get("row-2")).toBe("0ms");
    expect(delays.get("row-9")).toBe("210ms");
    expect(delays.has("row-1")).toBe(false);
  });

  test("does not run for lines the cache painted", () => {
    expect(
      openingStaggerFor(ids, { restoring: false, fromCache: true }),
    ).toBeNull();
  });

  test("does not run while history is still on its way", () => {
    expect(
      openingStaggerFor(ids, { restoring: true, fromCache: false }),
    ).toBeNull();
  });

  test("runs for a normal opening", () => {
    expect(
      openingStaggerFor(ids, { restoring: false, fromCache: false })?.size,
    ).toBe(8);
  });
});
