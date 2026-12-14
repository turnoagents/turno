import { describe, expect, test } from "bun:test";
import { DEFAULT_STALE_TIME_MS, queryClient } from "@/query-client";
import { router } from "@/router";

describe("a tab comes back without waiting on the network (#401)", () => {
  test("reads stay fresh for a while instead of going stale on arrival", () => {
    const staleTime = queryClient.getDefaultOptions().queries?.staleTime;
    expect(staleTime).toBe(DEFAULT_STALE_TIME_MS);
    expect(DEFAULT_STALE_TIME_MS).toBeGreaterThanOrEqual(15_000);
  });

  test("a link starts loading its screen on intent, and Query owns freshness", () => {
    expect(router.options.defaultPreload).toBe("intent");
    expect(router.options.defaultPreloadStaleTime).toBe(0);
  });
});
