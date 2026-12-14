import { expect, test } from "bun:test";
import type { ComputerSeat } from "../src/computer/computer-key";
import {
  createRunTokenEnd,
  createRunTokenSeats,
  runTokenKey,
  runTokenSecretId,
} from "../src/computer/run-token-file";

/**
 * P3 — the end hook forgets the file on the seat resolved at the end, not the seat the
 * file was written to.
 *
 * `putRunTokenFile` writes on the seat the turn built its tools for. `createRunTokenEnd`
 * resolves `seatFor(agentId, ownerUserId)` when the run ends. A person's seat can move
 * during a run (a computer reset, a migration, a supervisor that reassigns the seat);
 * the hook then asks the new seat to forget a file that only exists on the old one. The
 * file stays until the 20-minute expiry, and a run token that is still active is a
 * bearer credential for the endpoint.
 *
 * The fix is to remember the seat (or the secret id plus the computer address) when the
 * file is written, and forget it there.
 *
 * Expected failure: the hook calls `forgetSecret` on the later seat, not on the seat the
 * file was written to.
 */
test("P3: the end hook removes the file from the seat it was written to", async () => {
  const writtenSeat: ComputerSeat = {
    botId: "bot-a",
    key: { kind: "person", personId: "user-a" },
  };
  const laterSeat: ComputerSeat = {
    botId: "bot-a",
    key: { kind: "person", personId: "user-b" },
  };
  const forgotten: Array<{ seat: ComputerSeat; id: string }> = [];

  const seats = createRunTokenSeats();
  seats.remember(
    runTokenKey({ runId: "run-a", userId: "user-a", agentId: "bot-a" }),
    writtenSeat,
  );
  const end = createRunTokenEnd({
    runTokens: { end: () => undefined },
    gateway: {
      seatFor: async () => laterSeat,
      forgetSecret: async (seat, id) => {
        forgotten.push({ seat, id });
        return { removed: true };
      },
    },
    seats,
  });

  await end({ runId: "run-a", ownerUserId: "user-a", agentId: "bot-a" });

  expect(forgotten).toEqual([
    {
      seat: writtenSeat,
      id: runTokenSecretId("run-a", "user-a", "bot-a"),
    },
  ]);
});
