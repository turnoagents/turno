import { expect, test } from "bun:test";
import { modelOrigin, modelOriginLabel } from "@/lib/models/origin";

/*
 * The conversation menu's origin line. The catalogue's `source` says who serves the models, and
 * `/api/me/model-settings.source` says whose credential is in force; neither alone names all three
 * cases the CEO asked for. These cases pin the combination, including a provider the closed
 * `ModelSource` union does not know yet.
 */

test("a plan is the person's subscription, whatever the credential scope says", () => {
  expect(modelOrigin("chatgpt", "install")).toBe("subscription");
  expect(modelOrigin("claude", "you")).toBe("subscription");
});

test("the person's own key and the installation's model are told apart", () => {
  expect(modelOrigin("openai", "you")).toBe("yours");
  expect(modelOrigin("anthropic", "install")).toBe("company");
});

test("an unknown source or missing personal source says nothing", () => {
  expect(modelOrigin("openai", undefined)).toBeNull();
  expect(modelOrigin(undefined, "you")).toBeNull();
  expect(modelOrigin("deepseek", undefined)).toBeNull();
});

test("a provider newer than the type still follows the credential scope", () => {
  expect(modelOrigin("deepseek", "you")).toBe("yours");
  expect(modelOrigin("opencode-go", "install")).toBe("company");
});

test("each origin has its own label key", () => {
  expect(modelOriginLabel("subscription")).toBe("Your subscription");
  expect(modelOriginLabel("yours")).toBe("Your key");
  expect(modelOriginLabel("company")).toBe("Company AI");
});
