/**
 * The one place the browser talks to the API server.
 *
 * WHAT THIS REPLACES. Every read opened with the same four lines — fetch with `credentials`, check
 * `ok`, throw a sentence, unwrap the envelope — and every entity that wrote more than once grew its
 * own private copy of the same request helper: `agentRequest`, `componentRequest`, and two others,
 * identical apart from the fallback sentence. Four copies of one function is four places for the
 * `body.error` extraction to be forgotten, and it had been, in more than one of them.
 *
 * WHAT IT DOES NOT DO. It owns the transport and nothing about meaning. The envelope key and the
 * sentence a person reads are per-endpoint facts, so they stay at the call site — a client that
 * guessed the envelope would be a client that had to be argued with.
 */
import {
  CAPABILITIES_HEADER,
  COMPUTER_STEP_TAKEN,
  CONVERSATION_WORK_TURN,
  capabilitiesValue,
} from "@openbot/shared/client-capabilities";
import { CLIENT_HEADER, clientToken } from "@openbot/shared/client-version";
import i18n from "@/i18n";
import { noteClientRefusal } from "@/lib/client-version/refusal";
import {
  installRefusalMessage,
  ONLY_ITS_OWN_APP,
  reenterInstall,
  renewInstallBeforeExpiry,
} from "@/lib/desktop/install";
import { desktopShell } from "@/lib/desktop/shell";
import { appConfig } from "@/lib/generated/application-config";

/**
 * Who this page says it is. The web build always names itself; inside Turno Desktop the window is
 * named too, with the release of the page it loaded. That is the version the server can act on: a
 * shell older than its bundles has no API to be incompatible with, while an older page inside a new
 * shell does.
 */
function clientHeader(): string {
  const tokens = [clientToken("web", appConfig.release)];
  if (desktopShell()) tokens.push(clientToken("desktop", appConfig.release));
  return tokens.join(" ");
}

/**
 * The newer answers this app understands, as it lists them to its OpenBot (shared/
 * client-capabilities.ts): a server sends a newer shape only to an app that names it.
 *
 * - `computer-step-taken`: a computer step the server already ran, or is running, is answered as
 *   such, and never run here a second time (`approval-tools.tsx`, `lib/computers/call.ts`).
 * - `conversation-work-turn`: a conversation's work names the person's own turn the server is
 *   carrying on, and the conversation reads as working and follows it (`carriedByServer` in
 *   channel-chat.tsx); its work rows draw nothing for it.
 *
 * Ported from CopilotKit/OpenBot, #2290 and #2287 (MIT).
 */
export const PAGE_CAPABILITIES: readonly string[] = [
  COMPUTER_STEP_TAKEN,
  CONVERSATION_WORK_TURN,
];

/** {@link PAGE_CAPABILITIES} as the header and the conversation events socket carry it. */
export const CAPABILITIES = capabilitiesValue(PAGE_CAPABILITIES);

export type ClientOptions = {
  /** Absent means GET. */
  method?: string;
  /** Serialised as JSON, which is also what sets the content type. */
  body?: unknown;
  /** Sent as given, on top of this app's own header. */
  headers?: Record<string, string>;
  /**
   * What a person reads when the server sent no message of its own.
   *
   * Name the entity in it — "Couldn't load your Bots." rather than "Request failed" — because this
   * is the sentence that reaches the screen when the server is the one that broke.
   */
  fallback?: string;
  /** For the calls a Bot makes on a person's behalf, which are abandoned when the turn is. */
  signal?: AbortSignal;
};

/** Every request in this app is authenticated, and every one of them is JSON or nothing. */
async function send(path: string, options: ClientOptions): Promise<Response> {
  const headers: Record<string, string> = {
    ...options.headers,
    [CLIENT_HEADER]: clientHeader(),
    [CAPABILITIES_HEADER]: CAPABILITIES,
  };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const attempt = () =>
    fetch(path, {
      method: options.method,
      credentials: "include",
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
      ...(options.signal ? { signal: options.signal } : {}),
    });

  /*
   * #629: renew before the 12 h session ends, on the first request after six hours. The person
   * never meets the refusal, and a Mac that slept through the interval renews when they act.
   */
  await renewInstallBeforeExpiry().catch(() => false);
  const askedAt = Date.now();
  let response = await attempt();
  /*
   * A session the server no longer recognises, inside the app. The shell gets a fresh one-use code
   * and the page exchanges it here, in place, then the original request is tried once more: the
   * address, the component and a draft in the composer all stay. A plain browser has no shell, so
   * it keeps the "open from the app" page.
   */
  if (response.status === 403) {
    const body = (await response
      .clone()
      .json()
      .catch(() => undefined)) as { error?: string } | undefined;
    if (body?.error === ONLY_ITS_OWN_APP && (await reenterInstall(askedAt))) {
      response = await attempt();
    }
  }
  return response;
}

/**
 * A request whose failure is a value rather than a throw.
 *
 * For the endpoints where a refusal is the answer: the gateway declining a component call, or the
 * catalogue announcement that is allowed to come back empty. Those callers read the status
 * themselves, and turning a refusal into an exception would make the boundary working look like the
 * boundary breaking.
 */
export function tryClient(
  path: string,
  options: ClientOptions = {},
): Promise<Response> {
  return send(path, options).then(async (response) => {
    if (!response.ok) {
      const body = await response
        .clone()
        .json()
        .catch(() => undefined);
      noteClientRefusal(body);
    }
    return response;
  });
}

/** A refused request that keeps the status, so a screen can tell absence from failure. */
export class ClientError extends Error {
  readonly status: number;
  /**
   * The parsed body the server sent with the refusal, when it was an object.
   *
   * Kept so a caller can act on a code rather than on a sentence: setup refusals answer with
   * `error` and `canConfigure`, and the screen needs both to choose between Configure and Ask the
   * administrator.
   */
  readonly body?: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = "ClientError";
    this.status = status;
    this.body = body;
  }
}

/** Whether an error means the endpoint/feature is absent here, not that a working route failed. */
export function isServiceUnavailable(error: unknown): boolean {
  return (
    error instanceof ClientError &&
    (error.status === 404 || error.status === 501 || error.status === 503)
  );
}

/**
 * A request that throws when the server says no, carrying the server's own message.
 *
 * With a `key`, the JSON body is parsed and that key unwrapped, so a caller receives the payload
 * rather than the envelope it arrived in. Without one, the `Response` is returned for a caller that
 * only needed to know it worked.
 */
/**
 * A fallback sentence in the person's language where the catalogue has it, and as written where it
 * does not. The server's own message is never translated here: it is data, and says what failed.
 */
function sentence(text: string): string {
  return i18n.exists(text) ? i18n.t(text) : text;
}

export async function client<T>(
  path: string,
  key: string,
  options?: ClientOptions,
): Promise<T>;
export async function client(
  path: string,
  options?: ClientOptions,
): Promise<Response>;
export async function client<T>(
  path: string,
  keyOrOptions?: string | ClientOptions,
  maybeOptions?: ClientOptions,
): Promise<T | Response> {
  const key = typeof keyOrOptions === "string" ? keyOrOptions : undefined;
  const options =
    (typeof keyOrOptions === "string" ? maybeOptions : keyOrOptions) ?? {};

  const response = await send(path, options);

  if (!response.ok) {
    /*
     * The server's message is the useful one: it names the field or the permission that failed. The
     * fallback is only for the cases where it sent none, or sent something that is not JSON.
     */
    const body = (await response.json().catch(() => undefined)) as
      | { error?: string }
      | undefined;
    /*
     * #629: the install refusal is a known sentence, not arbitrary server prose. It is shown in
     * the person's language; every other server message stays exactly as sent.
     */
    const message =
      body?.error === ONLY_ITS_OWN_APP ? installRefusalMessage() : body?.error;
    /*
     * An app the server no longer serves is a screen, not an error to retry: the refusal store is
     * what makes the gate around every route draw it. It is still thrown, so the query that asked
     * settles instead of waiting forever.
     */
    noteClientRefusal(body);
    throw new ClientError(
      response.status,
      message ?? sentence(options.fallback ?? "That request failed."),
      body,
    );
  }

  if (key === undefined) return response;

  // A 204 or a non-JSON body used to throw a bare SyntaxError, and `null` or an array body threw
  // a TypeError on property access. Malformed success is a failed request with the fallback.
  const body = (await response.json().catch(() => null)) as unknown;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error(sentence(options.fallback ?? "That request failed."));
  }
  return (body as Record<string, T>)[key];
}
