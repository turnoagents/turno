/**
 * A model provider refusing a run, said in words a person can act on.
 *
 * Seen on OpenBot Desktop: a Bot on the LangGraph harness ended its turn in red with "Error code: 400
 * - Invalid 'tools': array too long. Expected an array with maximum length 128, but got an array with
 * length 202 instead." That is the OpenAI SDK's text for the provider's answer, passed through as the
 * RUN_ERROR both surfaces draw. Every harness has its own spelling of the same refusals: the Python
 * SDKs write "Error code: 400 - …", OpenAI's JS SDK "400 …", Claude Code "API Error: 500 …", and the
 * AI SDK under a built-in Bot throws an `APICallError` that carries the status.
 *
 * Here every one of them becomes a sentence naming the provider, what went wrong and the one thing to
 * do, and the provider's own text goes to the server log as `model-provider-refused`, where somebody
 * diagnosing it reads it. Anything that is not a provider's refusal passes through untouched: a Bot's
 * own error, an unreachable Bot, a stall, a stop.
 *
 * On the run rather than in each harness, so the Python harnesses keep sending the provider's words
 * (the server reads them to notice a retired model, see `model-rejection.ts`), and a harness somebody
 * else runs is told the same way as ours.
 */
import type { BaseEvent } from "@ag-ui/client";
import { Observable } from "rxjs";
import { currentEdition } from "../edition";
import {
  BILLING,
  billingMessage,
  billingRefusal,
  bodyMessage,
  chain,
  isSpendingLimitError,
} from "../model-billing";
import { isModelUnavailableMessage } from "../model-rejection";

/** What went wrong, as far as a person needs to know. */
export type RefusalKind =
  | "key"
  | "billing"
  | "rate_limit"
  | "model"
  /**
   * The model is real but outside what this account's plan bought (#379 R03). Kept apart from
   * `model`, which covers an unknown or retired model: the fix here is to choose another model or
   * upgrade the plan, and "try again" is advice that can never work.
   */
  | "plan"
  | "too_many_tools"
  | "too_long"
  | "too_large"
  | "provider_down"
  | "other";

export type Refusal = {
  kind: RefusalKind;
  /** The HTTP status the provider answered with, when the text or the error carries one. */
  status?: number;
  /** The provider's own message, for the log and for the billing sentence. */
  said: string;
  /**
   * When the limit lifts, in epoch milliseconds, when the provider said so (#129).
   *
   * A rate limit with no time in it makes the person retry blind: "wait a minute" is wrong when the
   * window is five hours and useless when it is two seconds. Providers say it in a `Retry-After`
   * header, in an `x-ratelimit-reset-*` header, or in the message itself; whichever arrived is turned
   * into one instant here, so the sentence can name it. Absent when the provider said nothing.
   */
  resetsAtMs?: number;
};

/**
 * The instant a provider's OWN WORDS name, when no header carries it.
 *
 * OpenAI puts it in the sentence — "Please try again in 1.8s", "in 6m0s" — and sends no usable
 * `Retry-After`. A fix that read only headers would keep telling the person the provider said
 * nothing, about a provider that said it in plain words. Anthropic writes "retry after 32 seconds".
 */
function resetInstantInText(text: string, nowMs: number): number | undefined {
  const match =
    /(?:try again|retry|resets?)\s+(?:in|after)\s+(?:(\d+)\s*h(?:ours?)?)?\s*(?:(\d+)\s*m(?:in(?:utes?)?)?)?\s*(?:([\d.]+)\s*(?:s|sec(?:onds?)?))?/i.exec(
      text,
    );
  if (!match) return undefined;
  const [h, m, s] = [match[1], match[2], match[3]].map((part) =>
    part === undefined ? 0 : Number(part),
  );
  const total = (h as number) * 3600 + (m as number) * 60 + (s as number);
  // A sentence with no number at all ("retry after a while") is not a time, and guessing is worse.
  return total > 0 ? nowMs + total * 1000 : undefined;
}

/**
 * The instant a provider's own headers say the limit lifts.
 *
 * Three spellings, read in the order of how precise they are. `Retry-After` is seconds, or an HTTP
 * date; `x-ratelimit-reset` is either epoch seconds or a duration in seconds depending on the vendor,
 * so a value that is plainly a duration (small) is added to now and one that is plainly an instant is
 * taken as it is. Anything unreadable is `undefined`: a wrong time is worse than no time.
 */
export function resetInstantFrom(
  headers:
    | { get(name: string): string | null }
    | Record<string, string | undefined>
    | undefined,
  nowMs = Date.now(),
): number | undefined {
  if (!headers) return undefined;
  /*
   * TWO SHAPES, because the AI SDK does not hand back a `Headers`. It puts the provider's response
   * headers on `APICallError.responseHeaders` as a plain object, which is why reading `.get` threw
   * and the instant was lost even when the provider had sent one. A real `Headers` is still accepted
   * where a caller has one.
   */
  const read = (name: string): string | null => {
    if (typeof (headers as { get?: unknown }).get === "function")
      return (headers as { get(name: string): string | null }).get(name);
    const plain = headers as Record<string, string | undefined>;
    const found =
      plain[name] ?? plain[name.toLowerCase()] ?? plain[name.toUpperCase()];
    return found === undefined ? null : String(found);
  };
  const retryAfter = read("retry-after")?.trim();
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return nowMs + seconds * 1000;
    const at = Date.parse(retryAfter);
    if (!Number.isNaN(at)) return at;
  }
  for (const name of [
    "x-ratelimit-reset-requests",
    "x-ratelimit-reset-tokens",
    "x-ratelimit-reset",
    "anthropic-ratelimit-requests-reset",
    "anthropic-ratelimit-tokens-reset",
  ]) {
    const value = read(name)?.trim();
    if (!value) continue;
    // "6m0s", "1.5s", "2h": the duration form OpenAI and Anthropic use.
    const duration = /^(?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?$/.exec(value);
    if (duration && (duration[1] || duration[2] || duration[3])) {
      const [h, m, s] = [duration[1], duration[2], duration[3]].map((part) =>
        part === undefined ? 0 : Number(part),
      );
      return (
        nowMs +
        ((h as number) * 3600 + (m as number) * 60 + (s as number)) * 1000
      );
    }
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) {
      // A small number is a duration in seconds; a large one is already an instant in seconds.
      return numeric > 1_000_000_000 ? numeric * 1000 : nowMs + numeric * 1000;
    }
    const at = Date.parse(value);
    if (!Number.isNaN(at)) return at;
  }
  return undefined;
}

/** Who refused, as the person knows them, and whether they signed in rather than pasted a key. */
export type RefusingProvider = {
  /** "OpenAI", "Anthropic", … or "Your model provider" when it can't be told. See `providerName`. */
  provider: string;
  signIn: boolean;
};

/** A harness saying the provider refused, in the provider's words. See agent-claude-sdk/src/adapter.py. */
export const MODEL_REFUSED = "OPENBOT_MODEL_REFUSED";
/** A harness saying the provider refused the credential. Both Python harnesses send it. */
export const MODEL_AUTH_REQUIRED = "OPENBOT_MODEL_AUTH_REQUIRED";
/** A harness saying the account is out of credit, already in words. See agent-langgraph-agui. */
const MODEL_BILLING = "OPENBOT_MODEL_BILLING";

/** The status a harness's text carries, in each SDK's spelling. */
const STATUS = [
  // OpenAI's and Anthropic's Python SDKs: "Error code: 400 - Invalid 'tools': array too long. …"
  /\bError code: (\d{3})\b/,
  // OpenAI's JS SDK, "400 Invalid 'tools': …", and Google's Python SDK, "429 RESOURCE_EXHAUSTED. …"
  /^(\d{3}) \S/,
  // Claude Code: "API Error: 500 Internal server error. …", "API Error: Request rejected (429) · …"
  /\bAPI Error: (?:Request rejected \()?(\d{3})\b/,
  // Claude Code, after its own retries: "API Error: Repeated 529 Overloaded errors. …"
  /\bAPI Error: Repeated (\d{3})\b/,
];

/**
 * The providers' own sentences, which say a provider refused even with no status beside them. A
 * framework on the AI SDK reports the message alone, and these are not things anything else says.
 */
const SIGNATURE =
  /incorrect api key provided|invalid x-api-key|you didn't provide an api key|api key not valid|invalid 'tools': array too long|maximum context length is|prompt is too long|rate limit reached for|you exceeded your current quota|does not exist or you do not have access to it|plan sharing limit reached|you've hit your limit|usage limit reached|plan limit reached|quota limit reached|1 request every \d+\s*min/i;

const KEY =
  /invalid_api_key|incorrect api key|invalid x-api-key|authentication_error|api key not valid|api_key_invalid|didn't provide an api key|invalid api key|api key is missing|missing api key|invalid authentication/i;
const TOOLS =
  /'tools'[^\n]{0,40}array too long|array_above_max_length[^\n]{0,80}tools|tools[^\n]{0,40}(?:array too long|at most \d+)|too many tools|function[_ ]declarations[^\n]{0,60}(?:at most|too many|maximum)/i;
const TOO_LONG =
  /context_length_exceeded|maximum context length|context window|prompt is too long|input is too long|too many (?:input )?tokens|exceeds the maximum number of tokens/i;
const TOO_LARGE =
  /request_too_large|request too large|payload too large|request entity too large|maximum allowed number of bytes/i;
const RATE =
  /rate[_ ]limit|too many requests|tokens per min|requests per min|resource_exhausted|plan sharing limit reached|you've hit your limit|usage[_ ]limit(?:[_ ]reached)?|plan limit reached|quota limit reached|1 request every \d+\s*min|\bdrip mode\b/i;
const MODEL =
  /model_not_found|issue with the selected model|not_found_error[^\n]{0,80}model/i;
/**
 * The provider naming the PLAN, not the model's existence (#379 R03).
 *
 * CommandCode answers a 403 `permission_error` whose body reads "MODEL_NOT_IN_PLAN: GPT-6 Astra
 * available in Provider and above plans or extra on demand usage". Read as `model`, that sentence
 * told the person the model did not exist and to try again, which never works. Matched before
 * `MODEL` in {@link kindOf}.
 */
const PLAN =
  /model_not_in_plan|not in (?:your|the|this) plan|isn't (?:part of|in) your plan|available in [^\n]{0,40}plans?|and above plans|plan[_ ]required|upgrade your plan|extra on demand/i;
const DOWN =
  /overloaded|server_error|internal server error|service unavailable|bad gateway|gateway timeout|temporarily unavailable|server had an error|\bapi_error\b/i;

function statusIn(text: string): number | undefined {
  for (const pattern of STATUS) {
    const found = pattern.exec(text)?.[1];
    const status = found === undefined ? Number.NaN : Number(found);
    if (status >= 400 && status <= 599) return status;
  }
  return undefined;
}

/** The provider's message with the SDK's status prefix taken off. */
function providerWords(text: string): string {
  return text
    .replace(/^Error code: \d{3}\s*-\s*/, "")
    .replace(/^\d{3} (?=\S)/, "")
    .trim();
}

function kindOf(text: string, status: number | undefined): RefusalKind {
  if (BILLING.test(text)) return "billing";
  if (status === 401 || KEY.test(text)) return "key";
  if (TOOLS.test(text)) return "too_many_tools";
  if (TOO_LONG.test(text)) return "too_long";
  if (status === 413 || TOO_LARGE.test(text)) return "too_large";
  /*
   * BEFORE `MODEL`, and for a 403 as well: a plan refusal is a permission the account does not
   * hold, not a model that does not exist or a server that went down (#379 R03).
   */
  if (PLAN.test(text)) return "plan";
  if (status === 429 || RATE.test(text)) return "rate_limit";
  if (
    isModelUnavailableMessage(text) ||
    MODEL.test(text) ||
    (status === 404 && /\bmodel\b/i.test(text))
  )
    return "model";
  if ((status !== undefined && status >= 500) || DOWN.test(text))
    return "provider_down";
  return "other";
}

/**
 * Claude Code's own error category, as the Claude harness sends it on `metadata.errorCategory`
 * (#431). The names are `AssistantMessageError` plus the few the CLI writes; anything else is
 * ignored, because this is a hint from another process and not a contract.
 *
 * WHY IT IS NEEDED. `kindOf` reads the provider's WORDS, and Claude Code's own sentences for a plan
 * limit — "You've hit your limit · resets 3pm" — carry no status, no rate-limit phrase and none of
 * Anthropic's API wording, so they landed in `other` and the person read "Claude turned down the
 * request" about a limit that lifts by itself. The harness knows the category from the protocol;
 * this is where that knowledge turns into the right sentence.
 */
const CATEGORY_KIND: Record<string, RefusalKind> = {
  rate_limit: "rate_limit",
  billing_error: "billing",
  server_error: "provider_down",
  invalid_request: "other",
  // "refusal" is Claude declining to answer, which the sentences already say as a request turned
  // down; it is deliberately not mapped to anything separate.
  authentication_failed: "key",
};

/**
 * The refusal in a harness's RUN_ERROR, or undefined when the text is not a provider's refusal.
 *
 * A refusal is known by a status in the SDK's spelling, by a code a harness of ours sets, or by one
 * of the providers' own sentences. The words then say which kind, and a harness that names the
 * category in `metadata.errorCategory` says it for the cases its own words do not (#431). Nothing
 * else is taken for one: a Bot that fails in its own words keeps them.
 */
export function readRefusalText(
  text: string,
  code?: string,
  category?: string,
): Refusal | undefined {
  if (code === MODEL_BILLING) return undefined;
  if (code?.startsWith("spending_limit_")) return undefined;
  const status = statusIn(text);
  if (code === MODEL_AUTH_REQUIRED)
    return { kind: "key", ...(status ? { status } : {}), said: text };
  if (status === undefined && code !== MODEL_REFUSED && !SIGNATURE.test(text))
    return undefined;
  const fromWords = kindOf(text, status);
  /*
   * THE CATEGORY BREAKS THE TIE THE WORDS CANNOT (#431), and only that: `other` means the words
   * said nothing this server recognises, and a category from the harness knows more than that. A
   * recognised kind always wins, so a sentence that names its status is never overridden by a
   * vaguer hint.
   */
  const kind =
    fromWords === "other" && category !== undefined
      ? (CATEGORY_KIND[category] ?? fromWords)
      : fromWords;
  /*
   * A HARNESS'S MESSAGE CARRIES THE TIME TOO (#129). This is the path a Python harness takes: the
   * provider's refusal arrives as text with the code `OPENBOT_MODEL_REFUSED`, and OpenAI's sentence
   * names the wait ("Please try again in 1.8s"). Without this, the same refusal was named with its
   * time on the built-in path and without it on the harness path — the same provider, two answers.
   */
  const resetsAtMs =
    kind === "rate_limit" ? resetInstantInText(text, Date.now()) : undefined;
  return {
    kind,
    ...(status ? { status } : {}),
    said: providerWords(text),
    ...(resetsAtMs ? { resetsAtMs } : {}),
  };
}

/**
 * The refusal in an error a run threw, or undefined when it is not a provider's refusal.
 *
 * A built-in Bot's model call throws the AI SDK's `APICallError`, with the status and the provider's
 * body on it, or a `RetryError` around several of them. A signed-in plan's model is a harness, whose
 * RUN_ERROR arrives as an error with the harness's code on it (`plan-model.ts`).
 */
export function readRefusal(error: unknown): Refusal | undefined {
  if (isSpendingLimitError(error)) return undefined;
  const links = chain(error);
  for (const link of links) {
    if (link.name === "OpenBotModelAuthenticationError")
      return { kind: "key", said: String(link.message ?? "") };
    if (link.name === "AI_LoadAPIKeyError")
      return { kind: "key", said: String(link.message ?? "") };
  }
  for (const link of links) {
    const status = link.statusCode;
    if (typeof status !== "number" || status < 400 || status > 599) continue;
    const said =
      bodyMessage(link.responseBody) ??
      (typeof link.message === "string" ? link.message : "");
    const body = typeof link.responseBody === "string" ? link.responseBody : "";
    const resetsAtMs =
      resetInstantFrom(
        link.responseHeaders as
          | { get(name: string): string | null }
          | Record<string, string | undefined>
          | undefined,
      ) ?? resetInstantInText(`${said} ${body}`, Date.now());
    return {
      kind: kindOf(`${said} ${body}`, status),
      status,
      said,
      ...(resetsAtMs ? { resetsAtMs } : {}),
    };
  }
  for (const link of links) {
    if (typeof link.message !== "string") continue;
    const refusal = readRefusalText(
      link.message,
      typeof link.code === "string" ? link.code : undefined,
    );
    if (refusal) return refusal;
  }
  return undefined;
}

/** Who refused, told from the provider's own words, for a Bot whose provider this server can't know. */
export function providerFromText(text: string): string | undefined {
  if (/openai\.com|platform\.openai/i.test(text)) return "OpenAI";
  if (/anthropic|claude\.com|x-api-key/i.test(text)) return "Anthropic";
  if (
    /googleapis|generativelanguage|RESOURCE_EXHAUSTED|API_KEY_INVALID/.test(
      text,
    )
  )
    return "Google";
  if (/\bx\.ai\b|console\.x\.ai/i.test(text)) return "xAI";
  return undefined;
}

/** The sentence a person reads: what happened, with whom, and the one thing to do. */
export function refusalSentence(
  refusal: Refusal,
  { provider, signIn }: RefusingProvider,
): string {
  const who =
    provider === "Your model provider" ? "your model provider" : provider;
  switch (refusal.kind) {
    case "key":
      return signIn
        ? `${provider} didn't accept your sign-in. Sign in to ${who} again, then resend your message.`
        : `${provider} didn't accept the API key. Check that it's set, correct and still active, then try again.`;
    case "billing":
      return billingMessage(provider, refusal.said);
    case "rate_limit": {
      /*
       * THE LIMIT IS NAMED WITH ITS TIME (#129, CEO 15/11). "Wait a minute" was the same sentence
       * whether the window was seconds or the whole day, and the person could not tell a spent
       * plan from a busy moment. When the provider said when it lifts, the sentence says it; when it
       * did not, the sentence says so instead of inventing a minute.
       */
      if (refusal.resetsAtMs) {
        const at = new Date(refusal.resetsAtMs);
        return `${provider}'s limit for this account is used up. It comes back at ${at.toISOString()}.`;
      }
      return `${provider}'s limit for this account is used up. The provider did not say when it comes back, so try again later.`;
    }
    case "plan":
      /*
       * NOT "TRY AGAIN" (#379 R03). The refusal is about what the account bought, so a retry on the
       * same model is guaranteed to fail the same way. The action is choosing another model, and the
       * person's own AI accounts screen is where a plan is changed.
       */
      return `${provider} refused this model because it isn't in this account's plan. Choose another model, or upgrade the plan.`;
    case "model":
      return `${provider} doesn't offer the model this Bot uses, or this account can't use it. Choose another model, then try again.`;
    case "too_many_tools":
      return `${provider} turned down the request because this Bot has more tools than the model accepts. Remove some of this Bot's apps, then try again.`;
    case "too_long":
      return `${provider} turned down the request because this conversation is too long for the model. Start a new conversation, then try again.`;
    case "too_large":
      return `${provider} turned down the request because it was too large. Remove some attachments or start a new conversation, then try again.`;
    case "provider_down":
      return `${provider} is having problems right now. Wait a few minutes, then try again.`;
    case "other":
      // The personal edition has no admin to ask: the one person there can choose the model.
      return currentEdition() === "personal"
        ? `${provider} turned down the request. Try again, or choose another model if it keeps happening.`
        : `${provider} turned down the request. Try again, or ask an admin if it keeps happening.`;
  }
}

/**
 * The stable code a provider refusal carries on its RUN_ERROR (`errorCode`). The app shows the sentence
 * in the person's language from this code; the English sentence stays in `message` for a client that
 * does not translate. Keep this list in step with the contract (CONTAS-3c-contrato.md, ERR-1).
 */
export const REFUSAL_CODES = [
  "provider_key_rejected",
  "provider_sign_in_rejected",
  "provider_out_of_credit",
  "provider_rate_limited",
  "provider_model_unavailable",
  /** The model is outside the account's plan (#379 R03). Its remedy is another model or a plan. */
  "provider_model_not_in_plan",
  "provider_too_many_tools",
  "provider_context_too_long",
  "provider_request_too_large",
  "provider_unavailable",
  "provider_refused",
] as const;
export type RefusalCode = (typeof REFUSAL_CODES)[number];

/**
 * The CUSTOM event that carries a run's stable code (`value.code`) and the provider's name
 * (`value.providerName`, when known). It comes right before the RUN_ERROR it belongs to. AG-UI's
 * RUN_ERROR keeps only its own fields, so the code cannot ride on the RUN_ERROR itself, and the
 * RUN_ERROR's harness `code` (the desktop reads `OPENBOT_MODEL_AUTH_REQUIRED`) stays as it was.
 */
export const RUN_ERROR_CODE_EVENT = "openbot.error";

/** The spending-limit refusal in this error, as the `openbot.error` value the app reads, or null. */
export function spendingLimitOf(error: unknown): {
  code: string;
  message: string;
  limitMicroUsd?: number;
  usage?: unknown[];
} | null {
  for (const link of chain(error)) {
    const code = [link.errorCode, link.code].find(
      (value): value is string =>
        typeof value === "string" && value.startsWith("spending_limit_"),
    );
    if (!code) continue;
    return {
      code,
      message: typeof link.message === "string" ? link.message : "",
      ...(typeof link.limitMicroUsd === "number"
        ? { limitMicroUsd: link.limitMicroUsd }
        : {}),
      ...(Array.isArray(link.usage) && link.usage.length > 0
        ? { usage: link.usage as unknown[] }
        : {}),
    };
  }
  return null;
}

export function runErrorCodeEvent(
  code: string,
  providerName?: string,
  /** When a rate limit lifts, epoch ms, when the provider said so (#129). */
  resetsAtMs?: number,
): BaseEvent {
  return {
    type: "CUSTOM",
    name: RUN_ERROR_CODE_EVENT,
    value: {
      code,
      ...(providerName ? { providerName } : {}),
      ...(resetsAtMs ? { resetsAtMs } : {}),
    },
  } as unknown as BaseEvent;
}

export function refusalCode(
  refusal: Refusal,
  { signIn }: RefusingProvider,
): RefusalCode {
  switch (refusal.kind) {
    case "key":
      return signIn ? "provider_sign_in_rejected" : "provider_key_rejected";
    case "billing":
      return "provider_out_of_credit";
    case "rate_limit":
      return "provider_rate_limited";
    case "model":
      return "provider_model_unavailable";
    case "plan":
      return "provider_model_not_in_plan";
    case "too_many_tools":
      return "provider_too_many_tools";
    case "too_long":
      return "provider_context_too_long";
    case "too_large":
      return "provider_request_too_large";
    case "provider_down":
      return "provider_unavailable";
    case "other":
      return "provider_refused";
  }
}

export class ModelRefusedError extends Error {
  /** The stable code and the provider's name, read by the app. See `refusalCode`. */
  errorCode?: RefusalCode;
  providerName?: string;
  constructor(sentence: string, options: { cause: unknown }) {
    super(sentence, options);
    this.name = "ModelRefusedError";
  }
}

/** The provider's words go here, where somebody diagnosing a refusal reads them. */
function logRefusal(
  bot: { id: string },
  provider: string,
  refusal: Refusal,
  raw: string,
): void {
  console.error(
    JSON.stringify({
      type: "model-provider-refused",
      bot: bot.id,
      provider,
      kind: refusal.kind,
      ...(refusal.status ? { status: refusal.status } : {}),
      error: raw,
    }),
  );
}

/**
 * A run's stream, with a provider's refusal said in words: in the RUN_ERROR a surface draws, and in
 * the error the run ends with.
 *
 * `who` is the provider this deployment runs the Bot on. Absent, for a Bot somebody else runs, the
 * provider is told from its own words when they name it.
 *
 * `untilError` is for a built-in Bot, whose model call sends its RUN_ERROR with the provider's bare
 * message and then throws the error that carries the status. The event waits for that error, so it
 * can be told from the error, which says more than the text.
 */
export function sayingProviderRefusals(
  stream: Observable<BaseEvent>,
  bot: { id: string },
  who: RefusingProvider | undefined,
  { untilError = false }: { untilError?: boolean } = {},
): Observable<BaseEvent> {
  const providerFor = (raw: string): RefusingProvider =>
    who ?? {
      provider: providerFromText(raw) ?? "Your model provider",
      signIn: false,
    };
  /** A RUN_ERROR said in words, preceded by its stable code once the run has started. */
  const sayRunError = (event: BaseEvent, started: boolean): BaseEvent[] => {
    const { message, code, metadata } = event as {
      message?: unknown;
      code?: unknown;
      metadata?: unknown;
    };
    if (typeof message !== "string") return [event];
    const refusal = readRefusalText(
      message,
      typeof code === "string" ? code : undefined,
      typeof (metadata as { errorCategory?: unknown } | undefined)
        ?.errorCategory === "string"
        ? (metadata as { errorCategory: string }).errorCategory
        : undefined,
    );
    if (!refusal) return [event];
    const provider = providerFor(message);
    logRefusal(bot, provider.provider, refusal, message);
    return [
      ...(started
        ? [
            runErrorCodeEvent(
              refusalCode(refusal, provider),
              provider.provider,
              refusal.resetsAtMs,
            ),
          ]
        : []),
      { ...event, message: refusalSentence(refusal, provider) } as BaseEvent,
    ];
  };
  /** The refusal's stable code and the provider's name, on the error they are thrown with. */
  const withCode = (
    error: Error,
    refusal: Refusal,
    provider: RefusingProvider,
  ): Error =>
    Object.assign(error, {
      errorCode: refusalCode(refusal, provider),
      providerName: provider.provider,
      // Carried through to `openbot.error` so the reserve knows the window's reset (#609).
      ...(refusal.resetsAtMs ? { resetsAtMs: refusal.resetsAtMs } : {}),
    });
  /** The sentence for a thrown error, or undefined when it is not a provider's refusal. */
  const fromError = (error: unknown): Error | undefined => {
    const raw = error instanceof Error ? error.message : String(error);
    const provider = providerFor(raw);
    // The billing sentence keeps its own reader, which prefers the provider's body to a retry count.
    const billing = billingRefusal(error, provider.provider);
    if (billing) {
      const refusal: Refusal = { kind: "billing", said: billing.message };
      logRefusal(bot, provider.provider, refusal, raw);
      return withCode(billing, refusal, provider);
    }
    const refusal = readRefusal(error);
    if (!refusal) return undefined;
    logRefusal(bot, provider.provider, refusal, raw);
    return withCode(
      new ModelRefusedError(refusalSentence(refusal, provider), {
        cause: error,
      }),
      refusal,
      provider,
    );
  };

  return new Observable<BaseEvent>((subscriber) => {
    let held: BaseEvent | undefined;
    let started = false;
    const emit = (events: BaseEvent[]) => {
      for (const out of events) subscriber.next(out);
    };
    const flush = () => {
      if (!held) return;
      const pending = held;
      held = undefined;
      emit(sayRunError(pending, started));
    };
    const subscription = stream.subscribe({
      next: (event) => {
        if (String(event.type) === "RUN_STARTED") started = true;
        if (event.type === "RUN_ERROR" && untilError) {
          flush();
          held = event;
          return;
        }
        flush();
        if (event.type === "RUN_ERROR") emit(sayRunError(event, started));
        else subscriber.next(event);
      },
      error: (error: unknown) => {
        // Turno's own spending limit ends the run with its own code and amount, never as a
        // provider's refusal: the app shows the spending Aviso in the person's language.
        const limit = spendingLimitOf(error);
        if (limit) {
          const { usage: paid, ...said } = limit;
          if (started)
            subscriber.next({
              type: "CUSTOM",
              name: RUN_ERROR_CODE_EVENT,
              value: said,
            } as unknown as BaseEvent);
          // The steps this run finished before the ceiling stopped it are still recorded: the
          // ledger reads usage from the terminal event (#348 L1). The runtime's own, when it has it.
          const heldUsage = (held as { usage?: unknown } | undefined)?.usage;
          const usage =
            Array.isArray(heldUsage) && heldUsage.length > 0 ? heldUsage : paid;
          subscriber.next({
            ...(held ?? {}),
            type: "RUN_ERROR",
            message: said.message,
            code: said.code,
            ...(usage ? { usage } : {}),
          } as unknown as BaseEvent);
          held = undefined;
          subscriber.complete();
          return;
        }
        const refused = fromError(error);
        if (refused) {
          // A provider's refusal ends the run as a RUN_ERROR event, not as a thrown error: a thrown
          // error reaches the surface with its message only, and the stable code would be lost.
          const { errorCode, providerName, resetsAtMs } = refused as Error & {
            errorCode?: RefusalCode;
            providerName?: string;
            resetsAtMs?: number;
          };
          if (started && errorCode)
            subscriber.next(
              runErrorCodeEvent(errorCode, providerName, resetsAtMs),
            );
          subscriber.next({
            ...(held ?? {}),
            type: "RUN_ERROR",
            message: refused.message,
          } as unknown as BaseEvent);
          held = undefined;
          subscriber.complete();
          return;
        }
        if (held) {
          const pending = held;
          held = undefined;
          emit(sayRunError(pending, started));
        }
        subscriber.error(error);
      },
      complete: () => {
        flush();
        subscriber.complete();
      },
    });
    return () => subscription.unsubscribe();
  });
}
