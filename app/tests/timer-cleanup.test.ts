import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { isPageVisible } from "../src/hooks/use-now";
import {
  claimStreamLease,
  isStreamLeaseBeatRunning,
} from "../src/lib/copilot/stream-lease";

// `stream-lease` opens its channel against `document` on the first claim; the shared preload
// registers happy-dom only while it evaluates Base UI, so each DOM test brings its own.
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

describe("app timer and visibility guards (#766)", () => {
  test("stream lease stops its 1s heartbeat interval once all held leases are released", () => {
    expect(isStreamLeaseBeatRunning()).toBe(false);
    const lease1 = claimStreamLease();
    const lease2 = claimStreamLease();
    expect(lease1.granted).toBe(true);
    expect(lease2.granted).toBe(true);
    expect(isStreamLeaseBeatRunning()).toBe(true);

    lease1.release();
    expect(isStreamLeaseBeatRunning()).toBe(true);

    lease2.release();
    expect(isStreamLeaseBeatRunning()).toBe(false);
  });

  test("isPageVisible reflects document.hidden and visibilityState", () => {
    const prevDoc = (globalThis as { document?: unknown }).document;
    try {
      (globalThis as { document?: unknown }).document = {
        hidden: false,
        visibilityState: "visible",
      };
      expect(isPageVisible()).toBe(true);

      (globalThis as { document?: unknown }).document = {
        hidden: true,
        visibilityState: "hidden",
      };
      expect(isPageVisible()).toBe(false);
    } finally {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  });
});
