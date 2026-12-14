/**
 * Sentinel review of #36 (task 29): the Prices tab hides resellers outside search and puts
 * connected providers first. The catalogue is models.dev's, so the official-provider allowlist is
 * checked against the real provider ids.
 */
import { describe, expect, test } from "bun:test";
import { orderAndFilterPriceRows } from "../src/lib/usage/prices-order";

const row = (provider: string, model: string, priced = true) => ({
  provider,
  model,
  priced,
});

describe("#36 attacks", () => {
  test("a reseller never appears outside search, even when it has an unpriced used model", () => {
    const rows = orderAndFilterPriceRows(
      [row("302ai", "custom-used-model", false), row("openai", "gpt-5")],
      { connectedProviders: [], search: "" },
    );
    expect(rows.some((entry) => entry.provider === "302ai")).toBe(false);
  });

  test("official first-party providers missing from the allowlist still appear outside search", () => {
    // These are first-party model makers in models.dev's catalogue. Hiding them outside search
    // makes an administrator believe their models have no price.
    const rows = orderAndFilterPriceRows(
      [
        row("nvidia", "nemotron-4"),
        row("inception", "mercury"),
        row("zai", "glm-4.6"),
        row("upstage", "solar-pro"),
      ],
      { connectedProviders: [], search: "" },
    );
    expect(rows.map((entry) => entry.provider).sort()).toEqual([
      "inception",
      "nvidia",
      "upstage",
      "zai",
    ]);
  });

  test("a connected provider comes first and a priced reseller appears only in search", () => {
    const catalogue = [
      row("openai", "gpt-5"),
      row("anthropic", "claude-sonnet"),
      row("openrouter", "claude-sonnet"),
      row("302ai", "gpt-5"),
    ];
    const connected = orderAndFilterPriceRows(catalogue, {
      connectedProviders: ["anthropic"],
      search: "",
    });
    expect(connected[0]?.provider).toBe("anthropic");
    expect(connected.some((entry) => entry.provider === "openrouter")).toBe(
      false,
    );
    expect(connected.some((entry) => entry.provider === "302ai")).toBe(false);

    const searched = orderAndFilterPriceRows(catalogue, {
      connectedProviders: ["anthropic"],
      search: "302AI",
    });
    expect(searched.map((entry) => entry.provider)).toEqual(["302ai"]);
  });
});
