import { expect, test } from "bun:test";
import { ClientError } from "../src/lib/client";
import {
  BLIP_RETRY_DELAYS_MS,
  queryClient,
  queryRetryDelay,
  shouldRetryQuery,
} from "../src/query-client";

test("provides a shared query client for application server state", () => {
  expect(typeof queryClient.getDefaultOptions().queries?.retry).toBe(
    "function",
  );
});

test("a restarting server (network error, 502, 503, 504) is retried for about 30 seconds (#419)", () => {
  for (const error of [
    new TypeError("Failed to fetch"),
    new ClientError(502, "Bad gateway"),
    new ClientError(503, "Unavailable"),
    new ClientError(504, "Timeout"),
  ]) {
    expect(shouldRetryQuery(0, error)).toBe(true);
    expect(shouldRetryQuery(BLIP_RETRY_DELAYS_MS.length - 1, error)).toBe(true);
    expect(shouldRetryQuery(BLIP_RETRY_DELAYS_MS.length, error)).toBe(false);
  }
  const waits = BLIP_RETRY_DELAYS_MS.map((_, index) =>
    queryRetryDelay(index, new TypeError("x")),
  );
  expect(waits).toEqual([1000, 2000, 4000, 8000, 15000]);
  expect(waits.reduce((a, b) => a + b, 0)).toBe(30_000);
});

test("401 and 403 are never retried, and other failures keep their single retry", () => {
  expect(shouldRetryQuery(0, new ClientError(401, "Sign in"))).toBe(false);
  expect(shouldRetryQuery(0, new ClientError(403, "No"))).toBe(false);
  expect(shouldRetryQuery(0, new ClientError(500, "Boom"))).toBe(true);
  expect(shouldRetryQuery(1, new ClientError(500, "Boom"))).toBe(false);
  expect(shouldRetryQuery(0, new ClientError(404, "Gone"))).toBe(true);
  expect(shouldRetryQuery(1, new ClientError(404, "Gone"))).toBe(false);
});

test("a read stuck on an error asks again when the tab returns, one that has data does not", () => {
  const opt = queryClient.getDefaultOptions().queries
    ?.refetchOnWindowFocus as (q: { state: { status: string } }) => boolean;
  expect(opt({ state: { status: "error" } })).toBe(true);
  expect(opt({ state: { status: "success" } })).toBe(false);
  expect(queryClient.getDefaultOptions().queries?.refetchOnReconnect).toBe(
    true,
  );
});

test("a 503 the app sent itself with an error body is an answer, not a restart", () => {
  const deliberate = new ClientError(503, "Not available", { error: "x" });
  expect(shouldRetryQuery(0, deliberate)).toBe(true);
  expect(shouldRetryQuery(1, deliberate)).toBe(false);
});
