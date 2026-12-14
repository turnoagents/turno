import { expect, test } from "bun:test";
import { antigravityPlanOptions } from "../src/model-accounts/antigravity-plan-models";

/**
 * A plan's models are agent-only: they carry the account they run on, never a conversation route.
 * Only connected accounts are offered, and the model ids are the CLI's own slugs.
 */
test("only connected accounts offer models, each naming its account", () => {
  const models = antigravityPlanOptions([
    {
      id: "account-a",
      label: "Conta A",
      email: "a@example.com",
      connected: true,
    },
    {
      id: "account-b",
      label: "Conta B",
      email: null,
      connected: false,
    },
  ]);
  expect(models.length).toBeGreaterThan(0);
  expect(
    models.every((model) => model.provider === "antigravity-plan"),
  ).toBeTrue();
  expect(models.every((model) => model.account?.id === "account-a")).toBeTrue();
  expect(
    models.every((model) => model.account?.via === "subscription"),
  ).toBeTrue();
  expect(models.some((model) => model.id === "gemini-4-neon-high")).toBeTrue();
  expect(models.every((model) => model.vendor === "Google")).toBeTrue();
});

test("capabilities shape the thinking levels when the catalogue knows the model", () => {
  const models = antigravityPlanOptions(
    [{ id: "a", label: "A", email: null, connected: true }],
    (id) =>
      id === "gemini-4-neon-high"
        ? { efforts: ["low", "medium", "high", "max"] }
        : undefined,
  );
  const neon = models.find((model) => model.id === "gemini-4-neon-high");
  expect(neon?.efforts).toEqual(["low", "medium", "high", "max"]);
  expect(neon?.defaultEffort).toBe("max");
  expect(
    models.find((model) => model.id === "gemini-4-carbon-high")?.efforts ??
      "none",
  ).toBe("none");
});
