import { describe, expect, test } from "bun:test";
import type { RuntimeModel } from "../src/copilot";
import { withInstallationModel } from "../src/model-settings/actor-model";

const base: RuntimeModel = {
  provider: "openai",
  defaultModel: "gpt-6-astra",
  listed: true,
};

describe("the installation's saved model", () => {
  test("replaces the model and keeps the plan that runs it", () => {
    const plan: RuntimeModel = {
      ...base,
      plan: {
        provider: "chatgpt",
        endpoint: new URL("http://127.0.0.1:1/"),
        token: "plan-token",
      },
    };
    const saved = withInstallationModel(plan, {
      provider: "openai",
      model: "gpt-6-luna",
    });
    expect(saved.defaultModel).toBe("gpt-6-luna");
    expect(saved.plan).toBe(plan.plan);
    // The harness only receives a name that came from its own listing.
    expect(saved.listed).toBe(true);
  });

  test("a key-backed installation keeps the listing flag it had", () => {
    const unlisted: RuntimeModel = { ...base, listed: false };
    expect(
      withInstallationModel(unlisted, {
        provider: "openai",
        model: "gpt-6-luna",
      }).listed,
    ).toBe(false);
    expect(
      withInstallationModel(unlisted, {
        provider: "openai",
        model: "gpt-6-luna",
      }).plan,
    ).toBeUndefined();
  });

  test("no saved model leaves the boot model untouched", () => {
    expect(withInstallationModel(base, null)).toBe(base);
  });
});
