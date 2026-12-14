import { createHash } from "node:crypto";
import type { ComputerSeat } from "./computer-key";
import type { ComputerGateway } from "./gateway";
import { RUN_TOKEN_TTL_MS, type RunTokens } from "./run-tokens";

/**
 * The one run-token file a run may have on its computer, and the end-of-run removal of it.
 *
 * WHY ONE FILE PER RUN, NOT ONE PER COMMAND. The file is the same path for the whole run; each
 * command rewrites it with a fresh signed token, so a long turn never reaches the 20-minute issue
 * window while the run is still active. That is the "issue per command, bound to the run" path the
 * adversarial review asked for: the short lifetime stays, and it starts again at the last command
 * rather than at the first model step.
 *
 * THE FILE BELONGS TO (PERSON, BOT, RUN ID), NOT TO THE RUN ID. A run id is supplied by the caller,
 * and two runs of different people or Bots can reuse one. `agent-computer` has a single secrets root,
 * so an id keyed by the run alone made the second run overwrite the first run's 0600 file, and the
 * end of the first forget the second's seat. The composite key keeps the files and seats apart; the
 * end hook names only its own.
 *
 * THE SEAT IS REMEMBERED WITH THE FILE. A person's seat can move during a run (a reset, a
 * supervisor migration). The end hook must forget the file on the computer that actually wrote it,
 * not on whatever seat the same person resolves to at the end. `createRunTokenSeats` is that small
 * map, keyed by the composite; the file and the seat leave together.
 *
 * THE SECRET ID IS A HASH OF THE COMPOSITE. `agent-computer` accepts `[A-Za-z0-9_-]{1,64}`; the
 * runtime adopts a caller-supplied run id, and a 60-character id made a 70-character secret id that
 * the computer refused. A 16-character base64url digest is stable, opaque and always short enough.
 *
 * The file is still 0600 and still expires on the computer. That expiry is the backstop for a
 * process that dies before its run does; the removal here is the ordinary path.
 */

/** The composite key of one run: person, Bot and run id, in a string no id can forge. */
export function runTokenKey(input: {
  runId: string;
  userId: string;
  agentId: string;
}): string {
  return `${input.userId}\u0000${input.agentId}\u0000${input.runId}`;
}

/**
 * The secret id for the composite. The person and Bot default to empty so the older tests can keep
 * asking for a run-id-only id; production always passes them.
 */
export function runTokenSecretId(
  runId: string,
  userId = "",
  agentId = "",
): string {
  const digest = createHash("sha256")
    .update(`${userId}\u0000${agentId}\u0000${runId}`)
    .digest("base64url")
    .slice(0, 16);
  return `turno-run-${digest}`;
}

export type RunTokenSeats = {
  /** The seat that wrote this run's file, remembered until the end hook takes it. */
  remember(key: string, seat: ComputerSeat): void;
  /** The seat to clean, or undefined when this run never wrote a file. */
  take(key: string): ComputerSeat | undefined;
};

export function createRunTokenSeats(): RunTokenSeats {
  const seats = new Map<string, ComputerSeat>();
  return {
    remember(key, seat) {
      seats.set(key, seat);
    },
    take(key) {
      const seat = seats.get(key);
      seats.delete(key);
      return seat;
    },
  };
}

/**
 * The person and Bot the file belongs to. The callers know them; the seat is the fallback, because
 * a person's seat carries the person and a Bot's carries the Bot. A Bot on a person's computer is
 * the common case and needs nothing extra.
 */
function ownerOf(
  seat: ComputerSeat,
  input: { userId?: string; agentId?: string },
): { userId: string; agentId: string } {
  return {
    userId:
      input.userId ??
      (seat.key.kind === "person" ? seat.key.personId : seat.botId),
    agentId: input.agentId ?? seat.botId,
  };
}

/** Put a fresh run token on its computer, remembering the seat that holds the file. */
export async function putRunTokenFile(
  gateway: Pick<ComputerGateway, "putSecret">,
  seat: ComputerSeat,
  input: {
    runId: string;
    value: string;
    userId?: string;
    agentId?: string;
    now?: number;
    seats?: RunTokenSeats;
  },
): Promise<{ path: string } | null> {
  const { userId, agentId } = ownerOf(seat, input);
  const key = runTokenKey({ runId: input.runId, userId, agentId });
  // Remembered even when the write fails: if a previous command wrote the same path, the end hook
  // still has to clean that seat.
  input.seats?.remember(key, seat);
  try {
    return await gateway.putSecret(seat, {
      id: runTokenSecretId(input.runId, userId, agentId),
      name: "TURNO_RUN_TOKEN",
      value: input.value,
      expiresAt: (input.now ?? Date.now()) + RUN_TOKEN_TTL_MS,
    });
  } catch {
    // The run still proceeds; a `gh` call without its file is refused by the wrapper.
    return null;
  }
}

/** Remove the run's token file. Best effort: the expiry is the backstop. */
export async function forgetRunTokenFile(
  gateway: Pick<ComputerGateway, "forgetSecret">,
  seat: ComputerSeat,
  input: { runId: string; userId: string; agentId: string },
): Promise<void> {
  await gateway
    .forgetSecret(
      seat,
      runTokenSecretId(input.runId, input.userId, input.agentId),
    )
    .catch(() => undefined);
}

/**
 * The `onRunEnd` hook every turn runner uses: revoke the signed token and delete its file.
 *
 * With `seats`, the exact computer that wrote the file is used. Without it, the old behaviour
 * resolves the current seat, which is only right when the seat has not moved; the production
 * callers pass the registry.
 */
export function createRunTokenEnd(deps: {
  runTokens: Pick<RunTokens, "end">;
  gateway?: Pick<ComputerGateway, "seatFor" | "forgetSecret">;
  seats?: RunTokenSeats;
}): (input: {
  runId: string;
  ownerUserId: string;
  agentId: string;
}) => Promise<void> {
  return async ({ runId, ownerUserId, agentId }) => {
    deps.runTokens.end(runId, ownerUserId, agentId);
    const key = runTokenKey({ runId, userId: ownerUserId, agentId });
    if (!deps.gateway) {
      deps.seats?.take(key);
      return;
    }
    try {
      /*
       * WITH THE REGISTRY, ONLY A RUN THAT WROTE A FILE IS CLEANED. Falling back to `seatFor` here
       * would call the computer at the end of every turn that never touched `gh`, and would name
       * the current seat rather than the writer. Without the registry — a caller predating #234b —
       * keep the old resolve-at-the-end behaviour.
       */
      if (deps.seats) {
        const seat = deps.seats.take(key);
        if (!seat) return;
        await forgetRunTokenFile(deps.gateway, seat, {
          runId,
          userId: ownerUserId,
          agentId,
        });
        return;
      }
      const seat = await deps.gateway.seatFor(agentId, ownerUserId);
      await forgetRunTokenFile(deps.gateway, seat, {
        runId,
        userId: ownerUserId,
        agentId,
      });
    } catch {
      // The token's own expiry is the backstop; cleanup must not replace the run's result.
    }
  };
}
