/**
 * Accounts a run must not be sent to for a while, after the provider said the account has no
 * credit (#621).
 *
 * WHY THIS IS NOT ONLY THE POOL'S STATUS. Hermes writes `exhausted` after a 402, and the catalogue
 * reads it, but that write is not guaranteed to land before the next message of a handoff — and the
 * handoff retries every minute. The memory below is the floor: the account that just refused for
 * lack of credit is skipped by the next run even while the pool read still says `ok`, so a repasse
 * does not repeat the same refusal until it gives up.
 *
 * It is deliberately per process and short: it is a retry damper, not a billing ledger. When it
 * expires the account is offered again, which is how a person who added credits gets back on it
 * without restarting anything.
 */

/** Five minutes: long enough for the minute-by-minute retry to stop, short enough to recover. */
export const OUT_OF_CREDIT_COOLDOWN_MS = 5 * 60_000;

const until = new Map<string, number>();

import { emitInternalAutomationEvent } from "../automations/events";

/** Benches one account for lack of credit, from now. */
export function markAccountOutOfCredit(
  accountId: string,
  nowMs: number = Date.now(),
): void {
  if (!accountId) return;
  until.set(accountId, nowMs + OUT_OF_CREDIT_COOLDOWN_MS);
  emitInternalAutomationEvent({
    id: `model_account_limit_${accountId}_${Math.floor(nowMs / 60_000)}`,
    type: "model_account.limit_reached",
    payload: {
      accountId,
      cooledDownUntilMs: nowMs + OUT_OF_CREDIT_COOLDOWN_MS,
    },
  });
}

/** Whether the account is still inside the credit cooldown at `nowMs`. */
export function accountOutOfCredit(
  accountId: string | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!accountId) return false;
  const at = until.get(accountId);
  if (at === undefined) return false;
  if (at <= nowMs) {
    until.delete(accountId);
    return false;
  }
  return true;
}

/** Tests and a reconnect that the person just fixed: forget every bench. */
export function clearAccountCooldowns(): void {
  until.clear();
}
