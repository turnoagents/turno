import { describe, expect, test } from "bun:test";
import type { ComputerSeat } from "../src/computer/computer-key";
import {
  createRunTokenEnd,
  createRunTokenSeats,
  putRunTokenFile,
  runTokenKey,
  runTokenSecretId,
} from "../src/computer/run-token-file";
import { RUN_TOKEN_TTL_MS } from "../src/computer/run-tokens";

const seat: ComputerSeat = {
  botId: "bot-a",
  key: { kind: "person", personId: "user-a" },
};

describe("the run-token file", () => {
  test("hashes the run id into a short, computer-safe name", () => {
    const id = runTokenSecretId("x".repeat(60));
    expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(id.length).toBeLessThanOrEqual(64);
    expect(runTokenSecretId("run-a")).toBe(runTokenSecretId("run-a"));
    expect(runTokenSecretId("run-a")).not.toBe(runTokenSecretId("run-b"));
  });

  test("is written once with a 20-minute expiry", async () => {
    const written: Array<{
      seat: ComputerSeat;
      input: { id: string; name: string; value: string; expiresAt: number };
    }> = [];
    const gateway = {
      putSecret: async (
        givenSeat: ComputerSeat,
        input: { id: string; name: string; value: string; expiresAt: number },
      ) => {
        written.push({ seat: givenSeat, input });
        return { path: `/run/secrets/${input.id}` };
      },
    };

    const file = await putRunTokenFile(gateway, seat, {
      runId: "run-a",
      value: "run-token-value",
      now: 1_000,
    });

    const id = runTokenSecretId("run-a", "user-a", "bot-a");
    expect(file).toEqual({ path: `/run/secrets/${id}` });
    expect(written).toEqual([
      {
        seat,
        input: {
          id,
          name: "TURNO_RUN_TOKEN",
          value: "run-token-value",
          expiresAt: 1_000 + RUN_TOKEN_TTL_MS,
        },
      },
    ]);
  });

  test("a computer that refuses the file leaves the run without a token", async () => {
    const gateway = {
      putSecret: async () => {
        throw new Error("the computer is unavailable");
      },
    };

    expect(
      await putRunTokenFile(gateway, seat, {
        runId: "run-a",
        value: "run-token-value",
      }),
    ).toBeNull();
  });
});

describe("the end of a run", () => {
  test("revokes the signed token and asks the computer to remove the file", async () => {
    const ended: string[] = [];
    const seats: Array<{ agentId: string; ownerUserId: string }> = [];
    const forgotten: Array<{ seat: ComputerSeat; id: string }> = [];
    const end = createRunTokenEnd({
      runTokens: {
        end: (runId) => {
          ended.push(runId);
        },
      },
      gateway: {
        seatFor: async (agentId, ownerUserId) => {
          seats.push({ agentId, ownerUserId });
          return seat;
        },
        forgetSecret: async (givenSeat, id) => {
          forgotten.push({ seat: givenSeat, id });
          return { removed: true };
        },
      },
    });

    await end({ runId: "run-a", ownerUserId: "user-a", agentId: "bot-a" });

    expect(ended).toEqual(["run-a"]);
    expect(seats).toEqual([{ agentId: "bot-a", ownerUserId: "user-a" }]);
    expect(forgotten).toEqual([
      { seat, id: runTokenSecretId("run-a", "user-a", "bot-a") },
    ]);
  });

  test("forgets the file on the seat that wrote it, not the seat at the end", async () => {
    const writtenSeat: ComputerSeat = {
      botId: "bot-a",
      key: { kind: "person", personId: "user-a" },
    };
    const laterSeat: ComputerSeat = {
      botId: "bot-a",
      key: { kind: "person", personId: "user-b" },
    };
    const seats = createRunTokenSeats();
    seats.remember(
      runTokenKey({ runId: "run-a", userId: "user-a", agentId: "bot-a" }),
      writtenSeat,
    );
    const forgotten: Array<{ seat: ComputerSeat; id: string }> = [];
    const end = createRunTokenEnd({
      runTokens: { end: () => undefined },
      seats,
      gateway: {
        seatFor: async () => laterSeat,
        forgetSecret: async (givenSeat, id) => {
          forgotten.push({ seat: givenSeat, id });
          return { removed: true };
        },
      },
    });

    await end({ runId: "run-a", ownerUserId: "user-a", agentId: "bot-a" });

    expect(forgotten).toEqual([
      {
        seat: writtenSeat,
        id: runTokenSecretId("run-a", "user-a", "bot-a"),
      },
    ]);
  });

  test("does not touch a computer for a run that never wrote a token file", async () => {
    const seats = createRunTokenSeats();
    let seatFor = 0;
    let forgotten = 0;
    const end = createRunTokenEnd({
      runTokens: { end: () => undefined },
      seats,
      gateway: {
        seatFor: async () => {
          seatFor += 1;
          return seat;
        },
        forgetSecret: async () => {
          forgotten += 1;
          return { removed: true };
        },
      },
    });

    await end({ runId: "run-a", ownerUserId: "user-a", agentId: "bot-a" });

    expect(seatFor).toBe(0);
    expect(forgotten).toBe(0);
  });

  test("revokes the token even where there is no computer to clean", async () => {
    const ended: string[] = [];
    const end = createRunTokenEnd({
      runTokens: {
        end: (runId) => {
          ended.push(runId);
        },
      },
    });

    await end({ runId: "run-a", ownerUserId: "user-a", agentId: "bot-a" });

    expect(ended).toEqual(["run-a"]);
  });

  test("a computer cleanup failure does not replace the run's result", async () => {
    const end = createRunTokenEnd({
      runTokens: { end: () => undefined },
      gateway: {
        seatFor: async () => {
          throw new Error("the computer is gone");
        },
        forgetSecret: async () => ({ removed: false }),
      },
    });

    await expect(
      end({ runId: "run-a", ownerUserId: "user-a", agentId: "bot-a" }),
    ).resolves.toBeUndefined();
  });
});
