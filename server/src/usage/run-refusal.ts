/**
 * The one shape a spending refusal takes, so the browser, a headless turn and the audit trail all
 * say the same thing about the same limit.
 *
 * `scope` is `monthly` for the agent's month and `run` for the ceiling on one run. The amounts are
 * micro-dollars; the message is the sentence a person reads, already in English because the server
 * is the one refusing (the app translates the code when it has a sentence of its own).
 */
export type BudgetRefusal = {
  scope: "monthly" | "run";
  /** The stable code the app translates into its spending-limit Aviso. */
  spendingCode: "spending_limit_month" | "spending_limit_run";
  message: string;
  /** The same sentence in Brazilian Portuguese, for a request that asks for it. */
  messagePt: string;
  limitMicroUsd: number;
  spentMicroUsd: number;
};

/** The refusal a model that is not on the team list takes, with the model named. */
export type ModelRefusal = {
  model: string;
  message: string;
};

/** Either half of the pre-run check, as one answer, or the check itself failing closed. */
export type RunRefusal =
  | ({ code: "budget_exceeded" } & BudgetRefusal)
  | ({ code: "model_not_allowed" } & ModelRefusal)
  | { code: "controls_unavailable"; message: string };

/**
 * Whether a request's `Accept-Language` leads with Portuguese. The browser sends this on every
 * call, including the runtime's `agent/run`, so the chat refusal can be the same language as the
 * screen without the server guessing from a stored preference it does not have.
 */
export function prefersPortuguese(
  acceptLanguage: string | null | undefined,
): boolean {
  if (!acceptLanguage?.trim()) return false;
  const first = acceptLanguage.split(",")[0]?.trim().toLowerCase() ?? "";
  return first === "pt" || first.startsWith("pt-");
}

/** The sentence a spend refusal is shown in, by the request's language. */
export function budgetMessage(
  refusal: BudgetRefusal,
  acceptLanguage: string | null | undefined,
): string {
  return prefersPortuguese(acceptLanguage)
    ? refusal.messagePt
    : refusal.message;
}
