import i18n from "@/i18n";

const reasons = {
  provider_key_rejected:
    "The AI provider rejected this account's key. Check the key in AI accounts and try again.",
  provider_sign_in_rejected:
    "The AI provider rejected this account's sign-in. Sign in again in AI accounts and try again.",
  provider_out_of_credit:
    "The AI account is out of credit or reached its spending limit. Add credit or increase the limit with the provider and try again.",
  /**
   * NAMED WITH ITS TIME (#129, CEO 15/11). "Wait a little" said the same thing for a two-second
   * window and a spent daily plan. When the provider said when the limit lifts, the sentence says
   * it; when it did not, the sentence admits that instead of inventing a delay.
   */
  provider_rate_limited:
    "This account's limit is used up. The provider did not say when it comes back, so try again later.",
  provider_rate_limited_until:
    "This account's limit is used up. It comes back at {{time}}.",
  provider_model_unavailable:
    "This model is not available on this account. Choose another model.",
  /**
   * The model exists and the account is fine: the PLAN does not include it (#379 R03). Saying "try
   * again" here would be false, so the sentence offers the two things that change the outcome.
   */
  provider_model_not_in_plan:
    "This model isn't in your account's plan. Choose another model, or upgrade the plan in AI accounts.",
  provider_too_many_tools:
    "There are too many tools for this model. Turn some off and try again.",
  provider_context_too_long:
    "The conversation is too long for this model. Start a new conversation or summarise what has been said.",
  provider_request_too_large:
    "The request is too large for the provider. Send a smaller text or attachment.",
  provider_unavailable:
    "The AI provider is unavailable or overloaded right now. Try again in a few minutes.",
  provider_refused:
    "The AI provider refused the request. Try again or rephrase your message.",
  model_proxy_unavailable:
    "Could not reach your AI accounts right now. Try again.",
  spending_limit_run:
    "This task stopped because it reached its spending limit of {{amount}}. Ask an admin to raise the limit, or try again with a smaller request.",
  spending_limit_month:
    "This task stopped because it reached this month's spending limit of {{amount}}. Ask an admin to raise the limit, or try again with a smaller request.",
  spending_limit_unknown_price:
    "I don't know the price of model {{model}}, so I can't keep to the spending limit. Ask an admin to choose another model or remove the limit.",
  spending_limit_unavailable:
    "I couldn't check the spending limit now. Try again.",
} as const;
export type ProviderRefusal = {
  message: string;
  accounts: boolean;
  /** The stable code, so a row can choose the Aviso instead of reading the sentence. */
  code?: string;
};
/**
 * Whether a notice's stable code is a provider's refusal of the model or account (#720).
 *
 * Spending limits have their own Aviso and are not a model to switch away from; the other refusals
 * are the ones "Try again" can retry with whatever model the person chose in the meantime.
 */
export function isModelRefusalCode(code: string | null | undefined): boolean {
  return (
    typeof code === "string" &&
    Object.hasOwn(reasons, code) &&
    !code.startsWith("spending_limit_")
  );
}

/**
 * Refusals that carrying on cannot get past: the same key, plan, model or request would be refused
 * again, so the notice offers a model change and Try again, not Carry on (#720). A provider that
 * was down, busy or refused for another reason can still be carried on (#422, #707): the turn the
 * server accepted is worth picking up.
 */
const needsChange = new Set([
  "provider_key_rejected",
  "provider_sign_in_rejected",
  "provider_out_of_credit",
  "provider_model_unavailable",
  "provider_model_not_in_plan",
  "provider_too_many_tools",
  "provider_context_too_long",
  "provider_request_too_large",
]);

export function refusalBlocksCarryOn(code: string | null | undefined): boolean {
  return typeof code === "string" && needsChange.has(code);
}

/**
 * The server's word for a provider it could not name. It arrives as data on the refusal event
 * (`providerName`), so the app must not repeat it: it is English prose, and putting it after
 * "Provedor:" in a Portuguese screen was the second half of #545's item 5.
 */
const UNNAMED_PROVIDER = "Your model provider";

export function providerRefusal(value: unknown): ProviderRefusal | null {
  if (!value || typeof value !== "object") return null;
  const data = value as {
    code?: unknown;
    providerName?: unknown;
    resetsAtMs?: unknown;
    limitMicroUsd?: unknown;
    model?: unknown;
    message?: unknown;
  };
  if (typeof data.code !== "string" || !Object.hasOwn(reasons, data.code))
    return null;
  const code = data.code as keyof typeof reasons;
  /*
   * "Provider: X." only when there is an X worth naming. A refusal from a provider the server could
   * not identify used to reach a Portuguese screen as "Provedor: Your model provider. Este modelo…",
   * which named nothing and read as a bug (#545).
   */
  const named =
    typeof data.providerName === "string" ? data.providerName.trim() : "";
  const prefix =
    named && named !== UNNAMED_PROVIDER
      ? i18n.t("Provider: {{name}}. ", { name: named })
      : "";
  if (code.startsWith("spending_limit_")) {
    const amount = spendingAmount(data);
    const model =
      typeof data.model === "string" && data.model.trim()
        ? data.model.trim()
        : (spendingModelFromMessage(data.message) ?? i18n.t("this model"));
    return {
      code,
      message: i18n.t(reasons[code], { amount, model }),
      accounts: false,
    };
  }
  /*
   * A rate limit is the one refusal whose sentence depends on WHEN, so it is built here rather than
   * read straight from the table (#129). The instant arrives as epoch milliseconds on the same
   * event that carries the code; it is drawn in the person's own language and time zone, and a value
   * that produced no usable date falls back to the sentence that admits the provider did not say.
   */
  if (code === "provider_rate_limited") {
    const at =
      typeof data.resetsAtMs === "number" ? new Date(data.resetsAtMs) : null;
    if (at && !Number.isNaN(at.getTime())) {
      const time = new Intl.DateTimeFormat(i18n.language, {
        hour: "2-digit",
        minute: "2-digit",
        ...(at.toDateString() === new Date().toDateString()
          ? {}
          : { day: "2-digit", month: "2-digit" }),
      }).format(at);
      return {
        message: prefix + i18n.t(reasons.provider_rate_limited_until, { time }),
        accounts: false,
      };
    }
  }
  return {
    code,
    message: prefix + i18n.t(reasons[code]),
    accounts:
      code === "provider_key_rejected" ||
      code === "provider_sign_in_rejected" ||
      code === "model_proxy_unavailable",
  };
}

/** A dollar amount for the spending sentence, from the structured field or the server's words. */
function spendingAmount(data: {
  limitMicroUsd?: unknown;
  message?: unknown;
}): string {
  const micro =
    typeof data.limitMicroUsd === "number" &&
    Number.isFinite(data.limitMicroUsd)
      ? data.limitMicroUsd
      : spendingAmountFromMessage(data.message);
  if (micro !== undefined) {
    if (micro > 0 && micro < 10_000) return i18n.t("less than US$ 0.01");
    const text = new Intl.NumberFormat(i18n.language, {
      style: "currency",
      currency: "USD",
    }).format(micro / 1_000_000);
    return /US\$/.test(text) ? text : text.replace("$", "US$ ");
  }
  return i18n.t("less than US$ 0.01");
}

function spendingAmountFromMessage(message: unknown): number | undefined {
  if (typeof message !== "string") return undefined;
  if (/less than US\$ 0\.01|menos de US\$ 0,01/i.test(message)) return 1;
  const match = /US\$\s*([\d.,]+)/.exec(message);
  if (!match?.[1]) return undefined;
  const value = Number(decimalOf(match[1].replace(/[.,]+$/, "")));
  return Number.isFinite(value) ? Math.round(value * 1_000_000) : undefined;
}

/**
 * "2.50" (en), "2,50" (pt-BR), "1,234.50" and "1.234,50" as a plain decimal. The last separator
 * followed by one or two digits is the decimal point; any other separator groups thousands.
 */
function decimalOf(text: string): string {
  const last = Math.max(text.lastIndexOf("."), text.lastIndexOf(","));
  const tail = last >= 0 ? text.slice(last + 1) : "";
  if (last < 0 || tail.length === 0 || tail.length > 2)
    return text.replace(/[.,]/g, "");
  return `${text.slice(0, last).replace(/[.,]/g, "")}.${tail}`;
}

function spendingModelFromMessage(message: unknown): string | undefined {
  if (typeof message !== "string") return undefined;
  return (
    /modelo ([^,]+),/.exec(message)?.[1] ?? /model ([^,]+),/.exec(message)?.[1]
  );
}
/** A fresh tracker per subscription prevents one run's error from leaking into the next. */
export function refusalTracker() {
  let pending: ProviderRefusal | null = null;
  return {
    reset() {
      pending = null;
    },
    onCustom(event: { name?: unknown; value?: unknown }) {
      if (event.name === "openbot.error")
        pending = providerRefusal(event.value);
    },
    take() {
      const value = pending;
      pending = null;
      return value;
    },
  };
}

/**
 * Whether a refusal means the model catalogue should be read again, now (#381 N4).
 *
 * A plan refusal is written into the account's cooldowns by the server, and the picker draws that
 * fact as "Not in your plan". Only after a reload did the row change, because nobody asked the
 * catalogue again: the refusal is the one signal that a listed model cannot run, so the read has to
 * follow it in the same session. Its own function so the rule is testable without a mounted chat.
 */
export function refetchCatalogueAfter(
  refusal: ProviderRefusal | null,
): boolean {
  return refusal?.code === "provider_model_not_in_plan";
}

/** The same refusal can arrive as the JSON body of a failed run POST. */
export function proxyRefusal(error: unknown): ProviderRefusal | null {
  const text =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  const start = text.indexOf("{");
  if (start < 0) return null;
  try {
    const body = JSON.parse(text.slice(start)) as {
      error?: unknown;
      code?: unknown;
      scope?: unknown;
      message?: unknown;
      limitMicroUsd?: unknown;
    };
    if (body.error === "budget_exceeded")
      return providerRefusal({
        code:
          typeof body.code === "string"
            ? body.code
            : body.scope === "monthly"
              ? "spending_limit_month"
              : "spending_limit_run",
        message: body.message,
        limitMicroUsd: body.limitMicroUsd,
      });
    /*
     * A paused Bot's 409 (#377, D19). The transcript draws the sentence and its Resume button from
     * the code, so the raw JSON body never reaches the page.
     */
    if (body.error === "agent_paused")
      return {
        code: "agent_paused",
        message: i18n.t("Agent paused. Resume?"),
        accounts: false,
      };
    return body.error === "model_proxy_unavailable"
      ? providerRefusal({ code: body.error })
      : null;
  } catch {
    return null;
  }
}
