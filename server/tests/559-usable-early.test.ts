import { describe, expect, test } from "bun:test";
import type { AccountModelCatalogue } from "../src/model-accounts/catalogue";
import { createActorModelCatalogue } from "../src/model-accounts/catalogue-for-actor";
import type {
  ModelCatalogue,
  ModelCatalogueReader,
  ModelOption,
} from "../src/model-catalogue";

/*
 * #559: the onboarding's `catalogueUsable` waited for the whole catalogue — the installation's
 * listing, every account and the Claude plans — to answer one boolean. It must answer on the first
 * usable source, not after the slowest one.
 */

const CLAUDE: ModelOption[] = [
  ["claude-opus-5-5", "Claude Opus 5.5"],
  ["claude-sonnet-5-5", "Claude Sonnet 5.5"],
  ["claude-haiku-5-5", "Claude Haiku 5.5"],
].map(([id, label]) => ({
  id: id as string,
  label: label as string,
  tier: "current" as const,
  isNew: false,
  provider: "claude-code",
  account: { id: `plan-${id}`, label: "plan", via: "subscription" as const },
}));

const FAST: ModelOption = {
  id: "deepseek/deepseek-v4.1-flash",
  label: "DeepSeek V4.1 Flash",
  tier: "current",
  isNew: false,
  provider: "commandcode",
  account: { id: "acc-cc", label: "CommandCode", via: "key" },
};

const slowCatalogue = {
  source: "openai",
  read: async () => {
    await Bun.sleep(1_000);
    return {
      provider: "openai",
      source: "openai",
      exposure: "all",
      default: "gpt-6-astra",
      models: [] as ModelOption[],
      choosable: false,
      usable: false,
    } as ModelCatalogue;
  },
  available: async () => {
    throw new Error("not used");
  },
  choose: async () => {
    throw new Error("not used");
  },
  allows: async () => false,
  effortsFor: async () => [],
  allowlist: () => undefined,
  capabilityFor: () => undefined,
  refresh: async () => {},
  start: () => () => {},
} as unknown as ModelCatalogueReader;

const accounts = {
  async modelsFor(input: { companyOnly?: boolean }) {
    return input.companyOnly ? [] : [FAST];
  },
  async hasModel() {
    await Bun.sleep(50);
    return true;
  },
  async routeFor() {
    return null;
  },
  async refreshScope() {},
  async accountsFor() {
    return [];
  },
} as unknown as AccountModelCatalogue;

describe("the onboarding asks whether one model can run (#559)", () => {
  test("a usable account answers before the slow installation and plans", async () => {
    const actor = createActorModelCatalogue({
      base: slowCatalogue,
      accounts,
      actorId: "person-1",
      installationCanRun: async () => false,
      agentOnlyModels: async () => {
        await Bun.sleep(1_000);
        return CLAUDE;
      },
      locale: "en",
    });
    const candidate = actor as unknown as {
      usable?: () => Promise<boolean>;
    };
    const started = performance.now();
    const usable = candidate.usable
      ? await candidate.usable()
      : await actor.read().then((catalogue) => catalogue.usable);
    const elapsed = performance.now() - started;

    expect(usable).toBe(true);
    expect(elapsed).toBeLessThan(500);
  });
});
