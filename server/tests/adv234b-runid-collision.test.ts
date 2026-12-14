import { expect, test } from "bun:test";
import type { ComputerSeat } from "../src/computer/computer-key";
import {
  createRunTokenEnd,
  createRunTokenSeats,
  putRunTokenFile,
} from "../src/computer/run-token-file";
import { createRunTokens } from "../src/computer/run-tokens";

/**
 * P2 — two runs with the same client-supplied run id share one token file and one seat
 * entry.
 *
 * `run-turn.ts` adopts `suppliedRunId` when the caller sends one, and both the secret id
 * (`hash(runId)`) and the new `runTokenSeats` registry are keyed only by the run id.
 * `agent-computer` stores every secret under one global root, so the second run's write
 * replaces the first run's 0600 file even when the seats differ. The first command's file
 * now carries the second run's token, and the second run's identity (person and Bot) is
 * what the endpoint's audit names. The end hook makes it worse: `take(runId)` returns the
 * last seat, so the end of the first run forgets the second run's file and leaves the
 * first run's file behind.
 *
 * The shared-computer company check stops this from becoming a cross-person GitHub token
 * with two people, and a per-person computer keeps seats in separate containers. This is
 * still a cross-run/cross-agent integrity hole on the shared computer, and a run id is
 * caller-controlled. Fix: reject a second active issue for the same run id, or namespace
 * the secret id and the seat registry by run + person + Bot.
 *
 * Expected failures: the current id is the same for both runs; the current end hook takes
 * the last seat, not the first run's.
 */
const seatA: ComputerSeat = {
  botId: "bot-a",
  key: { kind: "person", personId: "user-a" },
};
const seatB: ComputerSeat = {
  botId: "bot-b",
  key: { kind: "person", personId: "user-a" },
};

function gateway(
  ids: string[],
  forgotten: Array<{ seat: ComputerSeat; id: string }>,
) {
  return {
    putSecret: async (_seat: ComputerSeat, input: { id: string }) => {
      ids.push(input.id);
      return { path: `/run/${input.id}` };
    },
    forgetSecret: async (seat: ComputerSeat, id: string) => {
      forgotten.push({ seat, id });
      return { removed: true };
    },
  };
}

test("P2: two runs with the same client-supplied run id must not share one token file", async () => {
  const ids: string[] = [];
  const seats = createRunTokenSeats();
  const fileGateway = gateway(ids, []);

  await putRunTokenFile(fileGateway, seatA, {
    runId: "shared-run",
    value: "token-a",
    seats,
  });
  await putRunTokenFile(fileGateway, seatB, {
    runId: "shared-run",
    value: "token-b",
    seats,
  });

  expect(new Set(ids).size).toBe(2);
});

test("P2: the end of one run must not forget the other run's seat", async () => {
  const ids: string[] = [];
  const forgotten: Array<{ seat: ComputerSeat; id: string }> = [];
  const seats = createRunTokenSeats();
  const fileGateway = gateway(ids, forgotten);

  await putRunTokenFile(fileGateway, seatA, {
    runId: "shared-run",
    value: "token-a",
    seats,
  });
  await putRunTokenFile(fileGateway, seatB, {
    runId: "shared-run",
    value: "token-b",
    seats,
  });

  const endA = createRunTokenEnd({
    runTokens: { end: () => undefined },
    seats,
    gateway: {
      seatFor: async () => seatA,
      forgetSecret: fileGateway.forgetSecret,
    },
  });
  await endA({ runId: "shared-run", ownerUserId: "user-a", agentId: "bot-a" });

  expect(forgotten).toEqual([{ seat: seatA, id: ids[0] }]);
});

test("P2: a run id active for another person or Bot is replaced, not adopted", () => {
  const runTokens = createRunTokens({ secret: "adv234b-claim" });
  runTokens.issue({
    runId: "shared-run",
    userId: "user-a",
    agentId: "bot-a",
  });

  const other = runTokens.claim({
    runId: "shared-run",
    userId: "user-b",
    agentId: "bot-b",
  });
  expect(other.reassignedFrom).toBe("shared-run");
  expect(other.runId).not.toBe("shared-run");

  // The same person and Bot may resume the id: it is theirs, and issuing bumps the generation.
  expect(
    runTokens.claim({
      runId: "shared-run",
      userId: "user-a",
      agentId: "bot-a",
    }),
  ).toEqual({ runId: "shared-run" });
});
