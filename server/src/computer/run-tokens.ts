import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

/**
 * A short-lived token for one agent run, and the set of runs that are still active.
 *
 * WHY NOT THE COMPUTER TOKEN. `COMPUTER_TOKEN` belongs to a computer, and a computer can be shared
 * by several people (the company preview runs one shared computer). A token that proves only "some
 * Bot on this computer" cannot decide whose GitHub token to hand back. This one names the run, the
 * person and the Bot, is signed so a computer cannot make one up, and is refused once the run ends.
 *
 * THE RUN IS (PERSON, BOT, RUN ID), NOT THE ID ALONE. A run id is supplied by the caller, and two
 * runs of different people or Bots may reuse it. Keying the active set by the run id alone let one
 * run's `end` revoke the other's token. The key here is the composite; `end` without a person and
 * Bot still clears every entry carrying that run id, which is what the old callers and the tests do.
 *
 * EACH ISSUE REVOKES THE PREVIOUS TOKEN. The server reissues per command so a long turn never runs
 * past the 20-minute window, and the file is overwritten at the same time. A process that copied
 * the old file would otherwise keep a working bearer until the run ended. The active entry carries a
 * generation, the token carries the generation it was issued under, and only the current generation
 * verifies. Issuing bumps it.
 *
 * The value is a secret to the run, never to the person: it is delivered to the computer in a 0600
 * file for the command, and the wrapper sends it in a header. It is never written to the audit trail
 * or to a log.
 */

export type RunTokenGrant = {
  runId: string;
  userId: string;
  agentId: string;
  expiresAt: number;
  generation: number;
};

export type RunTokens = {
  /** Sign a token for this run and keep the run active until `end`. */
  issue(input: { runId: string; userId: string; agentId: string }): string;
  /** The grant a well-formed, unexpired, current-generation token names, or null. */
  verify(token: string): RunTokenGrant | null;
  /**
   * The run is over. With a person and a Bot, only that composite is ended; without them, every
   * entry carrying the run id is (the old callers and tests).
   */
  end(runId: string, userId?: string, agentId?: string): void;
  /** How many (person, Bot, run) entries are active; for tests and health. */
  active(): number;
  /**
   * The run id to adopt for this person and Bot. A supplied id already active for another person
   * or Bot is replaced by a fresh one, so two runs never share a token file, a seat or a revoked
   * token. The caller audits the replacement; this function only decides.
   */
  claim(input: { runId: string; userId: string; agentId: string }): {
    runId: string;
    reassignedFrom?: string;
  };
};

const VERSION = 1;
/** Long enough for a turn with a long command; short enough that a leaked token dies on its own. */
export const RUN_TOKEN_TTL_MS = 20 * 60_000;

type Payload = {
  v: number;
  runId: string;
  userId: string;
  agentId: string;
  /** Bumped by every issue; only the current value verifies. */
  gen: number;
  exp: number;
};

type ActiveRun = {
  generation: number;
  expiresAt: number;
};

/** The key of one run: a NUL cannot appear in an id, so the parts cannot be confused. */
function keyFor(runId: string, userId: string, agentId: string): string {
  return `${userId}\u0000${agentId}\u0000${runId}`;
}

function encode(payload: Payload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decode(value: string): Payload | null {
  try {
    const parsed = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as Partial<Payload> | null;
    if (
      !parsed ||
      parsed.v !== VERSION ||
      typeof parsed.runId !== "string" ||
      typeof parsed.userId !== "string" ||
      typeof parsed.agentId !== "string" ||
      typeof parsed.gen !== "number" ||
      !Number.isFinite(parsed.gen) ||
      typeof parsed.exp !== "number" ||
      !Number.isFinite(parsed.exp)
    )
      return null;
    return {
      v: VERSION,
      runId: parsed.runId,
      userId: parsed.userId,
      agentId: parsed.agentId,
      gen: parsed.gen,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function createRunTokens(options: {
  secret: string;
  ttlMs?: number;
  now?: () => number;
}): RunTokens {
  if (options.secret.trim() === "")
    throw new Error("A run token secret is required.");
  const ttlMs = options.ttlMs ?? RUN_TOKEN_TTL_MS;
  const now = options.now ?? Date.now;
  const active = new Map<string, ActiveRun>();

  const sign = (payload: string) =>
    createHmac("sha256", options.secret).update(payload).digest("base64url");

  return {
    issue(input) {
      const key = keyFor(input.runId, input.userId, input.agentId);
      const generation = (active.get(key)?.generation ?? 0) + 1;
      const exp = now() + ttlMs;
      active.set(key, { generation, expiresAt: exp });
      const payload = encode({ v: VERSION, ...input, gen: generation, exp });
      return `${payload}.${sign(payload)}`;
    },
    verify(token) {
      const [payload, signature, extra] = token.split(".");
      if (!payload || !signature || extra !== undefined) return null;
      const expected = sign(payload);
      const given = Buffer.from(signature);
      const wanted = Buffer.from(expected);
      if (given.length !== wanted.length || !timingSafeEqual(given, wanted))
        return null;
      const parsed = decode(payload);
      if (!parsed || parsed.exp <= now()) return null;
      const current = active.get(
        keyFor(parsed.runId, parsed.userId, parsed.agentId),
      );
      if (
        current === undefined ||
        current.generation !== parsed.gen ||
        current.expiresAt <= now()
      )
        return null;
      return {
        runId: parsed.runId,
        userId: parsed.userId,
        agentId: parsed.agentId,
        expiresAt: Math.min(parsed.exp, current.expiresAt),
        generation: parsed.gen,
      };
    },
    end(runId, userId, agentId) {
      if (userId !== undefined && agentId !== undefined) {
        active.delete(keyFor(runId, userId, agentId));
        return;
      }
      for (const key of [...active.keys()]) {
        if (key.split("\u0000")[2] === runId) active.delete(key);
      }
    },
    active() {
      return active.size;
    },
    claim(input) {
      for (const key of active.keys()) {
        const [userId, agentId, runId] = key.split("\u0000");
        if (
          runId === input.runId &&
          (userId !== input.userId || agentId !== input.agentId)
        )
          return { runId: randomUUID(), reassignedFrom: input.runId };
      }
      return { runId: input.runId };
    },
  };
}
