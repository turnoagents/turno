import { queryOptions } from "@tanstack/react-query";
import { ClientError, tryClient } from "@/lib/client";
import type { AccountProvider, ModelAccount, Strategy } from "./catalogue";

/**
 * The routes of "Contas de IA". Two scopes with the same shape: the signed-in person's own
 * accounts, and the company's, which only an administrator reaches. The scope comes from the
 * server's own session, never from anything sent here.
 */
export type Scope = "me" | "company";
const base = (scope: Scope) =>
  scope === "me" ? "/api/me/model-accounts" : "/api/admin/model-accounts";

export const accountKeys = {
  all: ["model-accounts"] as const,
  providers: (scope: Scope) => ["model-accounts", scope, "providers"] as const,
  list: (scope: Scope) => ["model-accounts", scope, "list"] as const,
};

export type AccountList = {
  accounts: ModelAccount[];
  /** `null` = nobody has chosen a way for this provider yet. */
  strategies: Record<string, Strategy | null>;
};

/** Null where the feature is not offered to this person (turned off, or not an admin). */
export function accountProvidersQueryOptions(scope: Scope) {
  return queryOptions({
    queryKey: accountKeys.providers(scope),
    retry: false,
    queryFn: async (): Promise<AccountProvider[] | null> => {
      const response = await tryClient(`${base(scope)}/providers`);
      if (response.status === 403 || response.status === 404) return null;
      if (!response.ok) throw new ClientError(response.status, "providers");
      const body = (await response.json()) as { providers: AccountProvider[] };
      return body.providers;
    },
  });
}

export function accountsQueryOptions(scope: Scope) {
  return queryOptions({
    queryKey: accountKeys.list(scope),
    retry: false,
    queryFn: async (): Promise<AccountList | null> => {
      const response = await tryClient(base(scope));
      if (response.status === 403 || response.status === 404) return null;
      if (!response.ok) throw new ClientError(response.status, "accounts");
      return (await response.json()) as AccountList;
    },
  });
}

/** What adding a key can answer, in the words the screens use. Never carries the key. */
export type AddResult =
  | { kind: "ok"; account: ModelAccount }
  | { kind: "bad" }
  | { kind: "no-balance" }
  | { kind: "unavailable" }
  | { kind: "offline" }
  | { kind: "invalid" }
  | { kind: "failed" };

/** The server tests the key with the provider before it keeps it; a refusal stores nothing. */
export async function addKeyAccount(
  scope: Scope,
  input: {
    provider: string;
    label: string;
    apiKey: string;
    /** The account this key is reconnecting; absent for a new account (#197). */
    replaces?: string;
  },
): Promise<AddResult> {
  try {
    const response = await tryClient(base(scope), {
      method: "POST",
      body: { ...input, type: "api_key" },
    });
    // 201 is a new account; 200 is the same row reconnected to a fresh credential (#197).
    if (response.status === 201 || response.status === 200) {
      const body = (await response.json()) as { account?: ModelAccount };
      if (!body.account) return { kind: "failed" };
      return { kind: "ok", account: body.account };
    }
    if (response.status === 400) {
      const error = await response
        .json()
        .then((body: { error?: string }) => body.error)
        .catch(() => undefined);
      return { kind: error === "invalid_request" ? "invalid" : "bad" };
    }
    if (response.status === 402) return { kind: "no-balance" };
    if (response.status === 422) return { kind: "unavailable" };
    if (response.status === 502) return { kind: "offline" };
    return { kind: "failed" };
  } catch {
    return { kind: "offline" };
  }
}

async function send(
  scope: Scope,
  path: string,
  method: string,
  body?: unknown,
) {
  const response = await tryClient(`${base(scope)}${path}`, { method, body });
  if (!response.ok) throw new ClientError(response.status, "request");
  return response;
}

export const removeAccount = (scope: Scope, id: string) =>
  send(scope, `/${id}`, "DELETE");

/**
 * Give an account its own name.
 *
 * The server owns the rule (its pattern, its length, and that the name never contains the key), so
 * a refusal comes back as a failure and the screen keeps what the person typed so they can fix it.
 */
export const renameAccount = (scope: Scope, id: string, label: string) =>
  send(scope, `/${id}`, "PATCH", { label });

export const moveAccount = (scope: Scope, id: string, priority: number) =>
  send(scope, `/${id}/priority`, "PATCH", { priority });

/** Turn an AI account off or back on without deleting its credentials (#715). */
export const setAccountEnabled = (scope: Scope, id: string, enabled: boolean) =>
  send(scope, `/${id}/enabled`, "PATCH", { enabled });

export const setStrategy = (
  scope: Scope,
  provider: string,
  strategy: Strategy,
) => send(scope, "/strategy", "PUT", { provider, strategy });

/** Where a subscription sign-in stands. The page and the code are the provider's; no token reaches here. */
export type SubscriptionLogin = {
  id: string;
  /**
   * `authorize` is a browser flow that waits for the person's pasted code (Claude); `pending` is a
   * device code the person types on the provider's page (ChatGPT and the others).
   */
  status:
    | "starting"
    | "authorize"
    | "pending"
    | "done"
    | "failed"
    | "cancelled"
    | "expired";
  url: string | null;
  code: string | null;
  callbackPort?: number | null;
  expiresAt: string;
  error: string | null;
  account?: ModelAccount | null;
};

export type StartResult =
  | { kind: "started"; login: SubscriptionLogin }
  | { kind: "in-progress" }
  | { kind: "unavailable" }
  | { kind: "invalid" }
  | { kind: "offline" }
  | { kind: "failed" };

export async function startSubscription(
  scope: Scope,
  input: { provider: string; label: string; mode?: "default" | "callback" },
): Promise<StartResult> {
  try {
    const response = await tryClient(`${base(scope)}/subscriptions`, {
      method: "POST",
      body: input,
    });
    if (response.status === 202) {
      const body = (await response.json()) as { login: SubscriptionLogin };
      return { kind: "started", login: body.login };
    }
    if (response.status === 409) return { kind: "in-progress" };
    if (response.status === 422) return { kind: "unavailable" };
    if (response.status === 400) return { kind: "invalid" };
    return { kind: "failed" };
  } catch {
    return { kind: "offline" };
  }
}

/**
 * The code the person pasted from the provider's page, for a flow that asks one back.
 *
 * It is the provider's code, not a credential this app keeps: the helper holds the PKCE verifier and
 * exchanges it, and nothing here stores it.
 */
export async function submitSubscriptionCode(
  scope: Scope,
  id: string,
  code: string,
): Promise<boolean> {
  try {
    const response = await tryClient(
      `${base(scope)}/subscriptions/${encodeURIComponent(id)}/code`,
      { method: "POST", body: { code } },
    );
    return response.status === 202;
  } catch {
    return false;
  }
}

/** Null when the login is gone (the server restarted, or it is not this person's). */
export async function readSubscription(
  scope: Scope,
  id: string,
): Promise<SubscriptionLogin | null> {
  const response = await tryClient(`${base(scope)}/subscriptions/${id}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new ClientError(response.status, "subscription");
  return ((await response.json()) as { login: SubscriptionLogin }).login;
}

export const cancelSubscription = (scope: Scope, id: string) =>
  tryClient(`${base(scope)}/subscriptions/${id}`, { method: "DELETE" }).catch(
    () => undefined,
  );
