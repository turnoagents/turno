import { describe, expect, test } from "bun:test";
import {
  type ModelPick,
  requestFor,
  shownPick,
  switchModel,
} from "@/lib/models/effort";
import type { ModelCatalogue, ModelOption } from "@/lib/models/queries";

/*
 * TWO ACCOUNTS, ONE MODEL ID (`SCRUM` 15/11, #104). The pick carries the account it was listed
 * under, and every step that reads it back must keep that account instead of taking the first one
 * with the same id — otherwise a reload moves the conversation to the other Claude account.
 */

const pessoal: ModelOption = {
  id: "claude-opus-5-5",
  label: "Claude Opus 5.5",
  tier: "current",
  provider: "anthropic",
  vendor: "anthropic",
  efforts: ["low", "high"],
  account: { id: "account-pessoal", label: "pessoal@example.com", via: "key" },
};

const trabalho: ModelOption = {
  ...pessoal,
  account: {
    id: "account-trabalho",
    label: "trabalho@example.com",
    via: "subscription",
  },
};

const catalogue: ModelCatalogue = {
  provider: "anthropic",
  source: "anthropic",
  exposure: "all",
  default: "claude-opus-5-5",
  choosable: true,
  usable: true,
  models: [pessoal, trabalho],
};

describe("the account follows the model", () => {
  test("picking a model of the other account switches the account", () => {
    const pick: ModelPick = {
      model: "claude-opus-5-5",
      effort: null,
      accountId: "account-pessoal",
    };

    expect(switchModel(pick, trabalho)).toMatchObject({
      model: "claude-opus-5-5",
      accountId: "account-trabalho",
    });
  });

  test("a saved pick is read back on its own account, not the first with that id", () => {
    const shown = shownPick(
      { model: "claude-opus-5-5", effort: null, accountId: "account-trabalho" },
      catalogue,
    );

    expect(shown?.accountId).toBe("account-trabalho");
  });

  test("the saved request keeps naming the account it was picked on", () => {
    const asked = requestFor(
      {
        model: "claude-opus-5-5",
        effort: null,
        accountId: "account-trabalho",
      },
      catalogue,
    );

    // The default model is saved as null, and the account still names whose credential it is.
    expect(asked).toEqual({
      model: null,
      effort: null,
      accountId: "account-trabalho",
    });
  });

  test("an account the catalogue no longer lists falls back to the model it still knows", () => {
    const shown = shownPick(
      { model: "claude-opus-5-5", effort: null, accountId: "account-gone" },
      catalogue,
    );

    expect(shown).toMatchObject({
      model: "claude-opus-5-5",
      accountId: "account-pessoal",
    });
  });
});
