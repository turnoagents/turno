import { describe, expect, test } from "bun:test";
import { createModelChoices } from "../src/channels/model-choice";
import type { ModelCatalogueReader } from "../src/model-catalogue";

/*
 * #365: a Claude plan's models are listed for the picker, but a plan runs a whole Bot through the
 * official CLI. A conversation pick that only the plan serves is refused before anything is saved.
 */
const models = [
  {
    id: "gpt-5.5",
    label: "GPT-5.5",
    tier: "current" as const,
    isNew: false,
    provider: "openai",
  },
  {
    id: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    tier: "current" as const,
    isNew: false,
    provider: "claude-code",
    efforts: ["max"],
    account: { id: "plan-1", label: "plano", via: "subscription" as const },
  },
];

const catalogue = {
  read: async () => ({
    source: "openai",
    default: "gpt-5.5",
    models,
    choosable: true,
    usable: true,
  }),
  allows: async (id: string) => models.some((model) => model.id === id),
  effortsFor: async () => ["max"],
} as unknown as ModelCatalogueReader;

function choices() {
  return createModelChoices({
    database: {} as never,
    model: { provider: "openai", defaultModel: "gpt-5.5" } as never,
    catalogue,
  });
}

describe("a Claude plan picked on one conversation (#365)", () => {
  test("is refused with a sentence that sends the person to the agent", async () => {
    await expect(
      choices().save("person-1", "channel-1", {
        model: "claude-opus-5-5",
        effort: "max",
        accountId: "plan-1",
      }),
    ).rejects.toThrow("A Claude plan runs the whole agent");
  });

  test("is refused even when the request names no account", async () => {
    await expect(
      choices().save("person-1", "channel-1", {
        model: "claude-opus-5-5",
        effort: null,
      }),
    ).rejects.toThrow("A Claude plan runs the whole agent");
  });
});
