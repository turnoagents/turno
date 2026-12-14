import { describe, expect, test } from "bun:test";
import { DeliveredParts } from "../src/files/parts";
import { SkillRevisionParts } from "../src/plugins/skill-revision-parts";

/**
 * Sentinel finding on #766: the new 30-minute TTL is measured from the last
 * delivery, not from the turn's end. A turn that stays active for longer than
 * 30 minutes (allowed: the inactivity limit is 15 min of silence, reset by
 * every event) loses files delivered early in the turn before it can write
 * them, and loses skill-revision notices the same way.
 */
describe("delivered parts survive a long turn until it writes (#766 review)", () => {
  test("a file delivered at minute 0 is still there when the turn writes at minute 31", () => {
    const parts = new DeliveredParts();
    const file = {
      id: "f1",
      name: "report.txt",
      size: 12,
      mimeType: "text/plain",
      kind: "code" as const,
    };
    parts.add("thread-long", file, 0);
    expect(parts.of("thread-long", 29 * 60_000)).toHaveLength(1);
    // The turn was alive the whole time; the TTL must not silently drop the file.
    expect(parts.of("thread-long", 31 * 60_000)).toHaveLength(1);
  });

  test("a skill revision delivered at minute 0 is still there when the turn writes at minute 31", () => {
    const revisions = new SkillRevisionParts();
    revisions.add(
      "thread-long",
      {
        type: "skill_revised",
        slug: "weekly-report",
        name: "Weekly report",
        version: 2,
        change: "updated",
        summary: "Added the missing section",
      },
      0,
    );
    expect(revisions.of("thread-long", 29 * 60_000)).toHaveLength(1);
    expect(revisions.of("thread-long", 31 * 60_000)).toHaveLength(1);
  });
});
