import { expect, test } from "bun:test";
import { localIntelligence } from "../src/persistence/local-intelligence";

test("LocalIntelligence.close() clears the shared singleton so the next caller gets a live pool", async () => {
  const url = "postgres://postgres:postgres@127.0.0.1:5432/openbot_test";
  const first = localIntelligence(url);
  const same = localIntelligence(url);
  expect(same).toBe(first);

  await first.close();

  const fresh = localIntelligence(url);
  try {
    expect(fresh).not.toBe(first);
  } finally {
    await fresh.close();
  }
});
