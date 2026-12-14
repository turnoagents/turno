import { afterEach, describe, expect, test } from "bun:test";
import {
  cachedRuntimeInfo,
  forgetRuntimeInfo,
  rememberRuntimeInfo,
} from "../src/copilot";

/**
 * #402 — one `/info` per person for a few seconds.
 *
 * `/info` builds every Bot a person can see, tools and all, and the app asked again on every
 * navigation: it was the slowest route of the nine tabs (p50 537 ms, p95 886 ms), and it answered
 * the same thing on every screen. The cache is per person (the answer is that person's roster) and
 * short (a Bot edited elsewhere must not stay invisible). The clock is passed in, so validity is a
 * fact the test states rather than one it waits for.
 */

const TTL_MS = 5_000;
const BODY = '{"version":"test","agents":{"a":{"name":"a"}}}';

describe("the cached runtime info", () => {
  afterEach(() => forgetRuntimeInfo());

  test("a cold person gets nothing, so the runtime builds the fleet", () => {
    expect(cachedRuntimeInfo("person-1", 1_000)).toBeNull();
  });

  test("a remembered answer is served with the headers the browser is owed", () => {
    rememberRuntimeInfo("person-1", BODY, 1_000);
    const hit = cachedRuntimeInfo("person-1", 1_000 + TTL_MS - 1);
    expect(hit?.body).toBe(BODY);
    expect(hit?.headers["content-type"]).toBe("application/json");
    // Private: the answer is one person's roster, and a shared cache must never hold it.
    expect(hit?.headers["cache-control"]).toBe(
      "private, max-age=0, must-revalidate",
    );
  });

  test("it expires at the TTL, and the expired entry is dropped", () => {
    rememberRuntimeInfo("person-1", BODY, 1_000);
    expect(cachedRuntimeInfo("person-1", 1_000 + TTL_MS)).toBeNull();
    // Dropped, not merely hidden: the next read at an earlier instant must still miss.
    expect(cachedRuntimeInfo("person-1", 1_000)).toBeNull();
  });

  test("it is per person: one person's roster never answers another", () => {
    rememberRuntimeInfo("person-1", BODY, 1_000);
    expect(cachedRuntimeInfo("person-2", 1_000)).toBeNull();
  });

  test("forgetting one person leaves the others", () => {
    rememberRuntimeInfo("person-1", BODY, 1_000);
    rememberRuntimeInfo("person-2", '{"agents":{}}', 1_000);
    forgetRuntimeInfo("person-1");
    expect(cachedRuntimeInfo("person-1", 1_000)).toBeNull();
    expect(cachedRuntimeInfo("person-2", 1_000)?.body).toBe('{"agents":{}}');
  });

  test("forgetting everybody is for a deployment-wide change", () => {
    rememberRuntimeInfo("person-1", BODY, 1_000);
    rememberRuntimeInfo("person-2", BODY, 1_000);
    forgetRuntimeInfo();
    expect(cachedRuntimeInfo("person-1", 1_000)).toBeNull();
    expect(cachedRuntimeInfo("person-2", 1_000)).toBeNull();
  });

  test("a created Bot is visible at once: the routes forget the answer before answering", () => {
    // `agents/routes.ts` calls `forgetRuntimeInfo(actor)` before the audit write, which is the one
    // path every create, edit and delete goes through. This pins the effect that call has.
    rememberRuntimeInfo("person-1", BODY, 1_000);
    expect(cachedRuntimeInfo("person-1", 1_001)).not.toBeNull();
    forgetRuntimeInfo("person-1");
    expect(cachedRuntimeInfo("person-1", 1_001)).toBeNull();
  });
});
