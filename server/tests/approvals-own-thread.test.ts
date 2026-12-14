import { describe, expect, test } from "bun:test";
import { isOwnThreadOfBot } from "../src/approvals/own-thread";

/** A thread store that knows one thread: its owner and the Bot it was started with. */
const store =
  (owner: string, threadAgent: string, threadId: string) =>
  async (ownerUserId: string, asked: string) => {
    if (ownerUserId !== owner || asked !== threadId)
      throw new Error("Thread not found.");
    return threadAgent;
  };

describe("a person's own chat with a Bot, which has no channel to be checked against", () => {
  test("accepted when the thread is theirs and was started with this Bot", async () => {
    expect(
      await isOwnThreadOfBot(
        store("ana", "assistente", "t-1"),
        "ana",
        "assistente",
        "t-1",
      ),
    ).toBe(true);
  });

  test("refused when the thread was started with another Bot", async () => {
    expect(
      await isOwnThreadOfBot(
        store("ana", "vendas", "t-1"),
        "ana",
        "assistente",
        "t-1",
      ),
    ).toBe(false);
  });

  test("refused for another person's thread, even with the same Bot", async () => {
    expect(
      await isOwnThreadOfBot(
        store("ana", "assistente", "t-1"),
        "bruno",
        "assistente",
        "t-1",
      ),
    ).toBe(false);
  });

  test("refused when the thread does not exist", async () => {
    expect(
      await isOwnThreadOfBot(
        store("ana", "assistente", "t-1"),
        "ana",
        "assistente",
        "t-missing",
      ),
    ).toBe(false);
  });

  test("refused when the thread has no Bot recorded", async () => {
    expect(
      await isOwnThreadOfBot(async () => null, "ana", "assistente", "t-1"),
    ).toBe(false);
  });
});
