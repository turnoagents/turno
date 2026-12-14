/**
 * #348 r2, R1: the ledger and the guard pass the AI SDK surface (`anthropic.messages`), the price
 * table is keyed by vendor (`anthropic`). The price store must find the vendor's row, and an
 * administrator's price for the exact surface must still win.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { like } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { modelPrices } from "../src/db/schema";
import { createPriceStore } from "../src/usage/prices";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prices = createPriceStore({ database });
const MODEL = "review-348-surface-model";

const row = (
  provider: string,
  input: number,
  source: "admin" | "models.dev",
) => ({
  provider,
  model: MODEL,
  inputMicroUsdPerMillion: input,
  outputMicroUsdPerMillion: input,
  source,
  effectiveFrom: new Date(0),
});

beforeAll(async () => {
  await database.delete(modelPrices).where(like(modelPrices.model, MODEL));
  await database
    .insert(modelPrices)
    .values(row("anthropic", 3_000_000, "models.dev"));
});

afterAll(async () => {
  await database.delete(modelPrices).where(like(modelPrices.model, MODEL));
  await database.$client.close();
});

test("a surface finds its vendor's price", async () => {
  const price = await prices.latest("anthropic.messages", MODEL);
  expect(price?.inputMicroUsdPerMillion).toBe(3_000_000);
  expect(await prices.latest("anthropic", MODEL)).not.toBeNull();
});

test("an administrator's price for the exact surface still wins", async () => {
  await database
    .insert(modelPrices)
    .values(row("anthropic.messages", 5_000_000, "admin"));
  const price = await prices.latest("anthropic.messages", MODEL);
  expect(price?.inputMicroUsdPerMillion).toBe(5_000_000);
});

test("an unknown model has no price", async () => {
  expect(
    await prices.latest("anthropic.messages", "nobody-prices-this"),
  ).toBeNull();
});
