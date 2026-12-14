import { describe, expect, test } from "bun:test";
import { DeliveredParts } from "../src/files/parts";
import { createActorCatalogueHolding } from "../src/model-accounts/actor-catalogues";
import { SkillRevisionParts } from "../src/plugins/skill-revision-parts";
import {
  cachedRuntimeInfo,
  forgetRuntimeInfo,
  RUNTIME_INFO_TTL_MS,
  rememberRuntimeInfo,
  runtimeInfoCacheSize,
} from "../src/runtime-info-cache";

describe("memory leak bounds (#766)", () => {
  test("runtimeInfoCache prunes expired entries and enforces maxEntries ceiling", () => {
    forgetRuntimeInfo();
    const t0 = 1_000_000;
    rememberRuntimeInfo("actor-1", '{"a":1}', t0, 3);
    rememberRuntimeInfo("actor-2", '{"a":2}', t0, 3);
    rememberRuntimeInfo("actor-3", '{"a":3}', t0, 3);
    expect(runtimeInfoCacheSize()).toBe(3);

    // Touch actor-1 so actor-2 becomes the oldest LRU entry.
    expect(cachedRuntimeInfo("actor-1", t0 + 100)?.body).toBe('{"a":1}');

    // Adding actor-4 with maxEntries=3 evicts actor-2.
    rememberRuntimeInfo("actor-4", '{"a":4}', t0 + 200, 3);
    expect(runtimeInfoCacheSize()).toBe(3);
    expect(cachedRuntimeInfo("actor-2", t0 + 200)).toBeNull();
    expect(cachedRuntimeInfo("actor-1", t0 + 200)?.body).toBe('{"a":1}');

    // Writing after TTL prunes expired entries automatically.
    const afterTtl = t0 + RUNTIME_INFO_TTL_MS + 1_000;
    rememberRuntimeInfo("actor-5", '{"a":5}', afterTtl, 3);
    expect(runtimeInfoCacheSize()).toBe(1);
    expect(cachedRuntimeInfo("actor-5", afterTtl)?.body).toBe('{"a":5}');
    forgetRuntimeInfo();
  });

  test("DeliveredParts evicts abandoned thread entries past TTL and maxThreads", () => {
    const parts = new DeliveredParts({ ttlMs: 1_000, maxThreads: 2 });
    const file = (id: string) => ({
      id,
      name: `${id}.txt`,
      size: 12,
      mimeType: "text/plain",
      kind: "code" as const,
    });

    parts.add("thread-1", file("f1"), 100);
    parts.add("thread-2", file("f2"), 200);
    parts.add("thread-3", file("f3"), 300);

    // Max threads = 2 evicts oldest thread-1.
    expect(parts.size()).toBe(2);
    expect(parts.of("thread-1", 300)).toEqual([]);
    expect(parts.of("thread-2", 300).map((p) => p.fileId)).toEqual(["f2"]);

    // A read is a use (#766 review): thread-2 keeps its part, and the abandoned thread-3 expires.
    expect(parts.of("thread-2", 1_400).map((p) => p.fileId)).toEqual(["f2"]);
    expect(parts.size()).toBe(1);

    // With no further use, the next write evicts thread-2 past its TTL.
    parts.add("thread-4", file("f4"), 3_000);
    expect(parts.of("thread-2", 3_000)).toEqual([]);
  });

  test("SkillRevisionParts evicts abandoned thread entries past TTL and maxThreads", () => {
    const revisions = new SkillRevisionParts({ ttlMs: 1_000, maxThreads: 2 });
    const part = (slug: string) => ({
      type: "skill_revised" as const,
      slug,
      name: slug,
      version: 1,
      change: "created" as const,
      summary: "summary",
    });

    revisions.add("thread-1", part("s1"), 100);
    revisions.add("thread-2", part("s2"), 200);
    revisions.add("thread-3", part("s3"), 300);

    expect(revisions.size()).toBe(2);
    expect(revisions.of("thread-1", 300)).toEqual([]);
    expect(revisions.of("thread-2", 300)).toHaveLength(1);

    // A read is a use (#766 review): the entry is renewed and the abandoned thread-3 expires.
    expect(revisions.of("thread-2", 1_400)).toHaveLength(1);
    expect(revisions.size()).toBe(1);

    // Without further use, a later write evicts it past the TTL.
    revisions.add("thread-4", part("s4"), 3_000);
    expect(revisions.of("thread-2", 3_000)).toEqual([]);
  });

  test("createActorCatalogueHolding enforces LRU maxEntries ceiling", () => {
    const holding = createActorCatalogueHolding<string>(2);
    expect(holding.get("actor-1", () => "cat-1")).toBe("cat-1");
    expect(holding.get("actor-2", () => "cat-2")).toBe("cat-2");
    expect(holding.size()).toBe(2);

    // Refresh actor-1 in LRU order so actor-2 is evicted next.
    expect(holding.get("actor-1", () => "rebuilt-1")).toBe("cat-1");
    expect(holding.get("actor-3", () => "cat-3")).toBe("cat-3");
    expect(holding.size()).toBe(2);

    // actor-2 was evicted and rebuilds; actor-1 was kept.
    let built2 = 0;
    expect(
      holding.get("actor-2", () => {
        built2 += 1;
        return "cat-2-new";
      }),
    ).toBe("cat-2-new");
    expect(built2).toBe(1);
  });
});
