export type DelegatedRoutinePart = {
  type: "delegated_routine_created";
  routineId: string;
  title: string;
  leader: string;
  member: string;
  instruction: string;
  cron: string;
  timezone: string;
  at: string;
};

/**
 * Why a delegated firing did not run, as a CODE.
 *
 * The run row stores the code, not a sentence: the server must not decide what language the person
 * reads, and a sentence written here would be the one thing the app could not translate. The words
 * for each code live in {@link ROUTINE_RUN_REASON_WORDS}, beside it, so a code added here without
 * words fails the server's own test rather than reaching the screen as `delegation_revoked`.
 */
export const DELEGATION_REVOKED = "delegation_revoked";

/**
 * The sentence a person reads for each code, in English, for the two surfaces that draw a run's
 * reason: the run row and the conversation's preview line.
 *
 * This is the same arrangement as `shared/approval-outcomes.ts`: the app translates exactly these
 * strings, so the server never sends a sentence nobody can translate, and changing one side cannot
 * leave the other behind.
 */
import { MODEL_NOT_IN_PLAN_FAILURE } from "./model-fallback";

export const ROUTINE_RUN_REASON_WORDS: Readonly<Record<string, string>> = {
  [DELEGATION_REVOKED]:
    "This routine did not run because the Bot is no longer a member of the leader's team or is unavailable.",
  provider_model_not_in_plan: MODEL_NOT_IN_PLAN_FAILURE,
};

/** The words for a stored run reason, or null when it is somebody else's free text. */
export function routineRunReasonWords(reason: string): string | null {
  return ROUTINE_RUN_REASON_WORDS[reason.trim()] ?? null;
}

export function isDelegatedRoutinePart(
  value: unknown,
): value is DelegatedRoutinePart {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    item.type === "delegated_routine_created" &&
    [
      "routineId",
      "title",
      "leader",
      "member",
      "instruction",
      "cron",
      "timezone",
      "at",
    ].every((key) => typeof item[key] === "string")
  );
}
