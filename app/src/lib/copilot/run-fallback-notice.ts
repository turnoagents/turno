import i18n from "@/i18n";
import { providerRefusal } from "./provider-refusal";

/**
 * What the conversation says under a turn whose answer came from another account (#558).
 *
 * A billing refusal is about the account, so the failover runs the same model on the next account
 * that serves it, or that account's paid default. The person is told which one answered: the money
 * moved, and a silent change of account is the kind of thing they find out from an invoice. The
 * account's own label is used, never its id, and a switch with no account named (an agent's own
 * fallback list) says only which model answered.
 *
 * A billing refusal (#558) and a model outside the account's plan (#553) are announced as before.
 * A rate limit (#609) adds the provider's own sentence and the instant the limit lifts: that is why
 * the agent stays on the reserve, and the person needs it to know when the own account returns.
 */
export function accountSwitchNotice(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const event = value as {
    model?: unknown;
    label?: unknown;
    accountLabel?: unknown;
    reason?: unknown;
  };
  if (
    (event.reason !== "provider_out_of_credit" &&
      event.reason !== "provider_model_not_in_plan" &&
      event.reason !== "provider_rate_limited") ||
    typeof event.model !== "string"
  )
    return null;
  const model = typeof event.label === "string" ? event.label : event.model;
  const account =
    typeof event.accountLabel === "string" ? event.accountLabel : null;
  const base = account
    ? i18n.t("The answer came from {{model}} on {{account}}.", {
        model,
        account,
      })
    : i18n.t("The answer came from {{model}}.", { model });
  const refusal =
    event.reason === "provider_rate_limited"
      ? providerRefusal({ ...event, code: event.reason })
      : null;
  return refusal ? `${base} ${refusal.message}` : base;
}
