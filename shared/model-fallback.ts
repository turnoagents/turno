/**
 * A run that could not use the model saved on its Bot, and what it used instead (#188).
 *
 * The model an agent carries is a preference, not a credential: it may come from an account that
 * is no longer connected, or from a plan that never served it. The run path used to send that id
 * to whatever account was connected and let the provider refuse it. It now resolves the saved
 * model against the person's own catalogue and falls back to a model a connected account serves,
 * saying so where the person will read it.
 */
export type ModelFallbackReason = "not_in_plan" | "not_connected";

export type ModelFallback = {
  /** The model saved on the Bot, as the person chose it. */
  requested: string;
  /** The model that actually answered the run. */
  chosen: string;
  reason: ModelFallbackReason;
};

export type ModelFallbackLocale = "pt-BR" | "en";

/** The #553 sentence for a plan refusal, in English: the app's translation key. */
export const MODEL_NOT_IN_PLAN_FAILURE =
  "This routine did not run: the saved model isn't in the connected account's plan, and no other account or model could answer. Choose another model for the agent or connect an account that serves it.";

/** The same sentence in the person's language, shared by the runner and the calendar (#569). */
export function routinePlanFailure(
  locale: ModelFallbackLocale = "pt-BR",
): string {
  return locale === "pt-BR"
    ? "Esta rotina não rodou: o modelo salvo não está no plano da conta conectada, e nenhuma outra conta ou modelo pôde responder. Escolha outro modelo no agente ou conecte uma conta que o sirva."
    : MODEL_NOT_IN_PLAN_FAILURE;
}

/**
 * The sentence a person reads when a run used another model.
 *
 * Written here, beside the type, so the two run surfaces that show it cannot drift; the server
 * picks the deployment's language because the person's own choice lives in the browser and never
 * reaches it (see `deliveryLocale` in `index.ts`).
 */
export function modelFallbackNotice(
  fallback: ModelFallback,
  locale: ModelFallbackLocale = "pt-BR",
): string {
  if (locale === "en") {
    return fallback.reason === "not_in_plan"
      ? `Ran with ${fallback.chosen} because ${fallback.requested} isn't in the connected account's plan.`
      : `Ran with ${fallback.chosen} because ${fallback.requested} isn't on any connected account.`;
  }
  return fallback.reason === "not_in_plan"
    ? `Rodou com ${fallback.chosen} porque ${fallback.requested} não está no plano da conta conectada.`
    : `Rodou com ${fallback.chosen} porque ${fallback.requested} não está em nenhuma conta conectada.`;
}

/**
 * The sentence a conversation shows when the answer came from another account (#558, #553).
 *
 * One fact, two readers: the browser draws it from the switch event, a headless routine or handoff
 * prefixes it to the reply. The words are the same as the app's own translation, so the two
 * surfaces cannot tell the person different things about the same switch.
 */
export function accountSwitchNotice(
  input: { model: string; account?: string | null },
  locale: ModelFallbackLocale = "pt-BR",
): string {
  if (locale === "en")
    return input.account
      ? `The answer came from ${input.model} on ${input.account}.`
      : `The answer came from ${input.model}.`;
  return input.account
    ? `A resposta veio de ${input.model} na conta ${input.account}.`
    : `A resposta veio de ${input.model}.`;
}

/** Why a run refused to start: no connected account serves a model and the deployment has no key. */
export function noRunnableModelNotice(
  locale: ModelFallbackLocale = "pt-BR",
): string {
  return locale === "en"
    ? "This run has no model to answer on: no connected account serves a model. Connect an account in Settings › AI accounts."
    : "Esta execução não tem modelo para responder: nenhuma conta conectada serve um modelo. Conecte uma conta em Configurações › Contas de IA.";
}
