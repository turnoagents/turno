import type { ModelOption } from "../model-catalogue";

/**
 * The small calls Turno makes for itself, on the person's own connected account.
 *
 * WHY. The approval reviewer, the tool chooser, the router and a conversation's name ask the
 * deployment's model, with its key or its plan. On the desktop there is usually neither: the person
 * connects an OpenCode Go or a DeepSeek account and the agents answer on it. Every small call then
 * failed closed, so Auto asked about each command, `ls` included, with "the reviewer is
 * unavailable" (#491).
 *
 * ONLY WHERE ONE PERSON OWNS EVERYTHING. The wiring gives this to single-user mode alone: the call is
 * about that person's own action and spends that person's own account. In a company nobody's account
 * pays for another person's review.
 */

/** One place the call can go: the account's proxy address, its token, and the model to ask. */
export type ConnectedEndpoint = {
  accountId: string;
  /** The OpenAI-compatible base, `/v1` included. */
  baseUrl: string;
  apiKey: string;
  model: string;
};

/** The places to ask, best first. Empty when no connected account can take the call. */
export type ConnectedModels = () => Promise<ConnectedEndpoint[]>;

/** Small and quick, by the names the providers give that line. Never a demonstration or a special model. */
const QUICK = /(^|[-/])(flash|haiku|luna|mini|nano)([-.]|$)/;
const NOT_A_CHAT = /embedding|decision|contributor|free|image|audio|vision/;

/** How a quick model is preferred: the ones the reviewer was measured on, then the rest by name. */
const PREFERRED = [/deepseek-v4\.1-flash/, /gpt-6-luna$/, /claude-haiku/];

const rank = (id: string) => {
  const at = PREFERRED.findIndex((pattern) => pattern.test(id));
  return at === -1 ? PREFERRED.length : at;
};

/**
 * One quick model per connected account, in the accounts' own order. `speaksChat` says whether the
 * account's provider answers Chat Completions, the one shape these calls use.
 */
export function quickModelPerAccount(
  models: readonly ModelOption[],
  speaksChat: (provider: string) => boolean,
): Array<{ accountId: string; provider: string; model: string }> {
  const best = new Map<
    string,
    { accountId: string; provider: string; model: string }
  >();
  for (const model of models) {
    const { account, provider } = model;
    if (!account || !provider || !speaksChat(provider)) continue;
    if (model.notInPlan === true) continue;
    if (model.accountStatus !== undefined && model.accountStatus !== "ok")
      continue;
    const id = model.id.toLowerCase();
    if (!QUICK.test(id) || NOT_A_CHAT.test(id)) continue;
    const held = best.get(account.id);
    if (held && rank(held.model.toLowerCase()) <= rank(id)) continue;
    best.set(account.id, { accountId: account.id, provider, model: model.id });
  }
  return [...best.values()];
}

/** How long an account that just refused is left alone by these calls. */
const REFUSED_MS = 5 * 60_000;
const refused = new Map<string, number>();

/** For tests: forget which accounts refused. */
export function resetConnectedRefusals(): void {
  refused.clear();
}

/**
 * One answer from the first connected account that gives one. An account that refuses (no credit, a
 * model withdrawn) is skipped for a few minutes, so the next command does not pay for the same
 * refusal again. Null when no account could be asked; throws when the ones asked did not answer.
 */
export async function askConnected(
  connected: ConnectedModels,
  body: (model: string) => Record<string, unknown>,
  options: {
    timeoutMs: number;
    signal?: AbortSignal;
    /** Dropped when the model refuses them with a 400: the prompt carries the shape too. */
    optional?: readonly string[];
    fetchImpl?: typeof fetch;
    now?: () => number;
  },
): Promise<string | null> {
  const now = options.now ?? Date.now;
  const call = options.fetchImpl ?? fetch;
  const endpoints = (await connected()).filter(
    (endpoint) => (refused.get(endpoint.accountId) ?? 0) <= now(),
  );
  if (endpoints.length === 0) return null;
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;
  let status = 0;
  for (const endpoint of endpoints) {
    const ask = (payload: Record<string, unknown>) =>
      call(`${endpoint.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${endpoint.apiKey}`,
        },
        body: JSON.stringify(payload),
        signal,
      });
    const full = body(endpoint.model);
    let response = await ask(full);
    if (response.status === 400 && options.optional?.length)
      response = await ask(
        Object.fromEntries(
          Object.entries(full).filter(
            ([key]) => !options.optional?.includes(key),
          ),
        ),
      );
    if (!response.ok) {
      status = response.status;
      refused.set(endpoint.accountId, now() + REFUSED_MS);
      continue;
    }
    const answer = (await response.json()) as {
      choices?: { message?: { content?: unknown } }[];
    };
    const content = answer.choices?.[0]?.message?.content;
    if (typeof content === "string" && content.trim()) return content;
    status = response.status;
  }
  throw new Error(`no connected account answered (last status ${status})`);
}
