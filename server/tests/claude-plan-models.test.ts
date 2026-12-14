import { describe, expect, test } from "bun:test";
import {
  CLAUDE_CLI_EFFORTS,
  CLAUDE_PLAN_MODELS,
  claudePlanOptions,
} from "../src/model-accounts/claude-plan-models";

/*
 * #370: the picker lists a Claude plan's models. The current line is Opus 5.5, Sonnet 5.5, Haiku 5.5
 * and Fable 5.2; the older ones follow under "Older models". Only the ids the official sources name.
 */
describe("the models a Claude plan offers the picker (#370)", () => {
  test("the current line comes first in Opus, Sonnet, Haiku, Fable order, then the older models", () => {
    expect(CLAUDE_PLAN_MODELS.map(([id, , tier]) => [id, tier])).toEqual([
      ["claude-opus-5-5", "current"],
      ["claude-sonnet-5-5", "current"],
      ["claude-haiku-5-5", "current"],
      ["claude-fable-5-2", "current"],
      ["claude-opus-5", "older"],
      ["claude-sonnet-5", "older"],
      ["claude-haiku-4-5", "older"],
    ]);
  });

  test("retired models are not listed", () => {
    const ids = CLAUDE_PLAN_MODELS.map(([id]) => id);
    for (const retired of [
      "claude-opus-4-1",
      "claude-opus-4",
      "claude-sonnet-4",
    ]) {
      expect(ids).not.toContain(retired);
    }
  });

  test("one row per model for each connected account, and none for an unconnected one", () => {
    const rows = claudePlanOptions([
      { id: "acc-1", email: "a@example.com", label: "Plan A", connected: true },
      { id: "acc-2", email: null, label: "Plan B", connected: false },
    ]);
    expect(rows).toHaveLength(CLAUDE_PLAN_MODELS.length);
    expect(new Set(rows.map((row) => row.account?.id))).toEqual(
      new Set(["acc-1"]),
    );
  });

  test("the account is named by its email, else its label, and always runs on a subscription", () => {
    const [byEmail] = claudePlanOptions([
      { id: "acc-1", email: "a@example.com", label: "Plan A", connected: true },
    ]);
    const [byLabel] = claudePlanOptions([
      { id: "acc-2", email: null, label: "Plan B", connected: true },
    ]);
    expect(byEmail?.account).toEqual({
      id: "acc-1",
      label: "a@example.com",
      via: "subscription",
    });
    expect(byLabel?.account?.label).toBe("Plan B");
  });

  test("the thinking levels are models.dev's for each model, and max is the default only where it exists (#393)", () => {
    const known: Record<string, string[] | undefined> = {
      "claude-opus-5-5": ["low", "medium", "high", "xhigh", "max"],
      "claude-sonnet-5": ["low", "medium", "high"],
      "claude-haiku-4-5": undefined, // thinks by budget, takes no level
    };
    const rows = claudePlanOptions(
      [{ id: "acc-1", email: null, label: "Plan A", connected: true }],
      (id) => (known[id] ? { efforts: known[id] } : undefined),
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get("claude-opus-5-5")?.efforts).toEqual(
      known["claude-opus-5-5"],
    );
    expect(byId.get("claude-opus-5-5")?.defaultEffort).toBe("max");
    expect(byId.get("claude-sonnet-5")?.efforts).toEqual(
      known["claude-sonnet-5"],
    );
    expect(byId.get("claude-haiku-4-5")?.efforts).toBeUndefined();
    // models.dev silent: the pinned CLI's own `--effort` levels (CEO, 13/12), max by default.
    for (const id of [
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
      "claude-fable-5-2",
    ]) {
      expect(byId.get(id)?.efforts).toEqual(CLAUDE_CLI_EFFORTS);
      expect(byId.get(id)?.defaultEffort).toBe("max");
    }
    for (const row of rows) expect(row.provider).toBe("claude-code");
  });
});

describe("Fable and the US$ 20 plan (CEO, 13/12)", () => {
  test("a Pro account does not list Fable; a Max account and an unknown plan do", () => {
    const rows = claudePlanOptions([
      { id: "pro", email: null, label: "Pro", connected: true, plan: "pro" },
      { id: "max", email: null, label: "Max", connected: true, plan: "max" },
      { id: "unk", email: null, label: "Unk", connected: true, plan: null },
    ]);
    const fableOn = (account: string) =>
      rows.some(
        (row) => row.account?.id === account && row.id === "claude-fable-5-2",
      );
    expect(fableOn("pro")).toBe(false);
    expect(fableOn("max")).toBe(true);
    expect(fableOn("unk")).toBe(true);
    expect(
      rows.some(
        (row) => row.account?.id === "pro" && row.id === "claude-opus-5-5",
      ),
    ).toBe(true);
  });
});
