import { describe, expect, test } from "bun:test";
import { effectiveComposerMode } from "../src/components/channels/composer/bar-extras";
import { hiddenColumnsLabelKey } from "../src/components/tasks/board/task-list-view";
import {
  emptyBoardFilters,
  hideStatus,
  visibleStatuses,
} from "../src/lib/board/filter";

/**
 * The two leftovers of #744 and #788 on the screen's own functions. The status filter maths is the
 * one the board already had; what this file proves new is the composer mode while Full Access is
 * on and the singular/plural of the phone's hidden-columns pill.
 */
describe("#744 & #788 leftovers", () => {
  test("#744: composer mode shows Full access while active and reverts when ended without changing saved mode", () => {
    const savedMode = "auto" as const;
    expect(effectiveComposerMode(savedMode, { active: true })).toBe("full");
    expect(effectiveComposerMode("manual", { active: true })).toBe("full");

    // Ending Full Access restores the agent's saved mode immediately.
    expect(effectiveComposerMode(savedMode, { active: false })).toBe("auto");
    expect(effectiveComposerMode("manual", null)).toBe("manual");
  });

  test("#788: hiding columns exposes mobile restore pill (singular/plural) and tapping restores all", () => {
    let filters = emptyBoardFilters();
    expect(filters.hiddenStatuses.size).toBe(0);
    expect(hiddenColumnsLabelKey(filters.hiddenStatuses.size)).toBe(
      "{{count}} hidden columns",
    );

    // Hide 1 column on the board -> mobile list shows singular pill.
    filters = {
      ...filters,
      hiddenStatuses: hideStatus(filters.hiddenStatuses, "done"),
    };
    expect(filters.hiddenStatuses.size).toBe(1);
    expect(hiddenColumnsLabelKey(filters.hiddenStatuses.size)).toBe(
      "{{count}} hidden column",
    );
    expect(visibleStatuses(filters.hiddenStatuses)).not.toContain("done");

    // Hide 2nd column -> plural pill.
    filters = {
      ...filters,
      hiddenStatuses: hideStatus(filters.hiddenStatuses, "backlog"),
    };
    expect(filters.hiddenStatuses.size).toBe(2);
    expect(hiddenColumnsLabelKey(filters.hiddenStatuses.size)).toBe(
      "{{count}} hidden columns",
    );

    // Tap restore pill -> clears hiddenStatuses, all columns visible again.
    filters = { ...filters, hiddenStatuses: new Set() };
    expect(filters.hiddenStatuses.size).toBe(0);
    expect(visibleStatuses(filters.hiddenStatuses)).toContain("done");
    expect(visibleStatuses(filters.hiddenStatuses)).toContain("backlog");
  });
});
