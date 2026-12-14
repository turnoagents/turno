import { routineRunReasonWords } from "@openbot/shared/delegated-routine";
import {
  ROUTINE_AGENT_UNREACHABLE,
  routineAgentUnreachable,
} from "./failure-text";

/**
 * The i18n key for a routine run's stored reason.
 *
 * The server stores a CODE (`delegation_revoked`), never a sentence, so what language a person
 * reads is decided here. A known code resolves to the English sentence, which is itself the
 * translation key; anything else — an older row written before codes, a provider's own message —
 * is returned untouched and drawn as it is.
 *
 * Use it with `t`: `t(routineReasonKey(run.error))`.
 */
export function routineReasonKey(reason: string): string {
  if (reason === ROUTINE_AGENT_UNREACHABLE)
    return routineAgentUnreachable("en");
  return routineRunReasonWords(reason) ?? reason;
}
