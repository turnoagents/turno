import { expect, test } from "bun:test";
import { groupModelsByVendor, modelInUse } from "../src/lib/models/accounts";
import type { ModelCatalogue, ModelOption } from "../src/lib/models/queries";

const model = (
  id: string,
  label: string,
  vendor: string | undefined,
  extra: Partial<ModelOption> = {},
): ModelOption => ({ id, label, ...(vendor ? { vendor } : {}), ...extra });

const mixed: ModelOption[] = [
  model("opus", "Claude Opus 5.5", "anthropic"),
  model("gpt-6.1", "GPT-6.1 Terra", "openai"),
  model("gemini", "Gemini 4", "google"),
  model("gpt-5.4", "GPT-5.4", "openai"),
  model("haiku", "Claude Haiku 5.5", "anthropic"),
  model("gpt-5.10", "GPT-5.10", "openai"),
  model("gpt-4", "GPT-4", "openai", { tier: "older" }),
];

test("the models of one provider sit together, the provider in use first", () => {
  const groups = groupModelsByVendor(mixed, { currentVendor: "openai" });
  expect(groups.map((group) => group.vendor)).toEqual([
    "openai",
    "anthropic",
    "google",
  ]);
  // Nothing is added or dropped.
  expect(
    groups.flatMap((group) => group.models.map((m) => m.id)).sort(),
  ).toEqual(mixed.map((m) => m.id).sort());
});

test("inside a provider: current before older, each run alphabetical with numbers read as numbers", () => {
  const openai = groupModelsByVendor(mixed, { currentVendor: "openai" })[0];
  expect(openai?.models.map((m) => m.label)).toEqual([
    "GPT-5.4",
    "GPT-5.10",
    "GPT-6.1 Terra",
    "GPT-4",
  ]);
  const anthropic = groupModelsByVendor(mixed)[0];
  expect(anthropic?.vendor).toBe("anthropic");
  expect(anthropic?.models.map((m) => m.label)).toEqual([
    "Claude Haiku 5.5",
    "Claude Opus 5.5",
  ]);
});

test("without a provider in use the others keep the server's order", () => {
  expect(groupModelsByVendor(mixed).map((group) => group.vendor)).toEqual([
    "anthropic",
    "openai",
    "google",
  ]);
  expect(
    groupModelsByVendor(mixed, { currentVendor: "xai" }).map((g) => g.vendor),
  ).toEqual(["anthropic", "openai", "google"]);
});

test("a model that names no vendor takes the account's, else its own group", () => {
  const list = [model("a", "Alias A", undefined), model("b", "B", "openai")];
  expect(
    groupModelsByVendor(list, { fallbackVendor: "openai" }).map((g) => [
      g.vendor,
      g.models.map((m) => m.id),
    ]),
  ).toEqual([["openai", ["a", "b"]]]);
  expect(groupModelsByVendor(list).map((g) => g.vendor)).toEqual([
    null,
    "openai",
  ]);
});

test("the model in use is found the way the picker finds it", () => {
  const catalogue: ModelCatalogue = {
    provider: "openai",
    source: "openai",
    exposure: "all",
    usable: true,
    default: "gpt-6.1",
    choosable: true,
    models: [
      model("gpt-6.1", "GPT-6.1", "openai", {
        provider: "openai",
        account: { id: "acc-1", label: "A" },
      }),
      model("gpt-6.1", "GPT-6.1", "openai", {
        provider: "openai",
        account: { id: "acc-2", label: "B" },
      }),
    ],
  };
  expect(
    modelInUse(catalogue, { model: "gpt-6.1", accountId: "acc-2" }),
  ).toEqual({
    accountId: "acc-2",
    provider: "openai",
  });
  expect(modelInUse(catalogue, { model: "gpt-6.1" })?.accountId).toBe("acc-1");
  expect(modelInUse(catalogue, { model: "unknown" })?.accountId).toBe("acc-1");
  expect(modelInUse(undefined, { model: "gpt-6.1" })).toBeUndefined();
});
