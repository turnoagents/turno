/**
 * #36 — Prices tab ordering and reseller filtering:
 * - Connected-account providers appear first, then official first-party providers.
 * - Resellers (e.g., 302ai, openrouter) are hidden by default and only appear when searching.
 */

import { describe, expect, test } from "bun:test";
import {
  classifyPriceProvider,
  orderAndFilterPriceRows,
} from "../src/lib/usage/prices-order";

const CATALOG = [
  { provider: "302ai", model: "gpt-4o-mini", priced: true },
  { provider: "openrouter", model: "claude-sonnet-4", priced: true },
  { provider: "anthropic", model: "claude-sonnet-4", priced: true },
  { provider: "google", model: "gemini-2.5-pro", priced: true },
  { provider: "openai", model: "gpt-5", priced: true },
  { provider: "deepseek", model: "deepseek-r1", priced: true },
];

describe("#36 Prices tab ordering and reseller filter", () => {
  test("lists connected providers first, then official providers, and hides resellers when search is empty", () => {
    const rows = orderAndFilterPriceRows(CATALOG, {
      connectedProviders: ["google"],
      search: "",
    });

    expect(rows.map((r) => `${r.provider}/${r.model}`)).toEqual([
      "google/gemini-2.5-pro",
      "anthropic/claude-sonnet-4",
      "deepseek/deepseek-r1",
      "openai/gpt-5",
    ]);
    expect(rows.some((r) => r.provider === "302ai")).toBe(false);
    expect(rows.some((r) => r.provider === "openrouter")).toBe(false);
  });

  test("normalizes provider aliases (openai-codex, claude-code) as connected", () => {
    const connected = new Set(["openai", "anthropic"]);
    expect(classifyPriceProvider("openai-codex", connected)).toBe("connected");
    expect(classifyPriceProvider("claude-code", connected)).toBe("connected");
    expect(classifyPriceProvider("302ai", connected)).toBe("reseller");
  });

  test("shows resellers only when searching and preserves connected > official > reseller order", () => {
    const byReseller = orderAndFilterPriceRows(CATALOG, {
      connectedProviders: ["anthropic"],
      search: "302ai",
    });
    expect(byReseller.map((r) => r.provider)).toEqual(["302ai"]);

    const byModel = orderAndFilterPriceRows(CATALOG, {
      connectedProviders: ["anthropic"],
      search: "claude-sonnet",
    });
    expect(byModel.map((r) => r.provider)).toEqual(["anthropic", "openrouter"]);
  });

  test("keeps unpriced used models from visible providers pinned at the top while still hiding resellers", () => {
    const withUnpriced = [
      ...CATALOG,
      { provider: "302ai", model: "custom-used-model", priced: false },
      { provider: "anthropic", model: "claude-custom", priced: false },
    ];
    const rows = orderAndFilterPriceRows(withUnpriced, {
      connectedProviders: ["openai"],
      search: "",
    });
    expect(rows.some((r) => r.provider === "302ai")).toBe(false);
    expect(rows[0]).toEqual({
      provider: "anthropic",
      model: "claude-custom",
      priced: false,
    });
    expect(rows[1]?.provider).toBe("openai");
  });
});
