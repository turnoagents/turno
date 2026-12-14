import { queryOptions } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { ClientError, client, tryClient } from "@/lib/client";

/**
 * How first-run connects an AI, on the routes the server has.
 *
 * TWO WAYS, AND BOTH ARE ASKED FOR, NOT ASSUMED.
 * - A key is the person's own: `/api/me/model-settings` (GET, PUT, DELETE) and
 *   `/api/me/model-settings/providers`. Only the providers that say `perPersonKey` take one, and an
 *   administrator who turns bring-your-own off makes every one of them say false.
 * - An account sign-in (ChatGPT, and Google when `capabilities.googleSignIn`) is the company's, so
 *   it is the administrator's: the code flow of `/api/admin/model-accounts/<provider>`.
 * Whoever sets nothing up uses the company's AI (`source: "install"`), which is a state, not an
 * error. A 403 or a 404 from any of these is "not yours to do here", never a failure.
 */

export type AccountProvider = "chatgpt" | "google";

const accountPath = (provider: AccountProvider) =>
  `/api/admin/model-accounts/${provider}`;
const ME = "/api/me/model-settings";

export const aiKeys = {
  account: (provider: AccountProvider) => ["first-run", "account", provider],
  mine: ["first-run", "my-model-settings"],
  providers: ["first-run", "my-providers"],
};

/** What the server says about this person's AI. `source` is whose it is; never a key. */
export type MyModelSettings = {
  provider: string | null;
  model: string | null;
  credential: { status: "configured" | "missing" };
  source: "you" | "install";
  fallback: { provider: string; model: string } | null;
  /** False when the administrator turned bring-your-own off. */
  byok: boolean;
};

export type MyProvider = {
  id: string;
  label: string;
  auth: "api_key" | "account";
  /** Whether this person may bring their own key for it. */
  perPersonKey: boolean;
  models: { id: string; label: string }[];
};

/** Null on a server that does not have the route, which reads as "nothing here to say". */
export function myModelSettingsQueryOptions() {
  return queryOptions({
    queryKey: aiKeys.mine,
    retry: false,
    queryFn: async (): Promise<MyModelSettings | null> => {
      const response = await tryClient(ME);
      return response.ok ? ((await response.json()) as MyModelSettings) : null;
    },
  });
}

export function myProvidersQueryOptions() {
  return queryOptions({
    queryKey: aiKeys.providers,
    retry: false,
    queryFn: async (): Promise<MyProvider[]> => {
      const response = await tryClient(`${ME}/providers`);
      return response.ok ? ((await response.json()) as MyProvider[]) : [];
    },
  });
}

/** The key vendor a provider row stands for, when the guided key path knows it. */
export function vendorOf(provider: MyProvider): KeyVendor | null {
  const id = `${provider.id} ${provider.label}`.toLowerCase();
  if (id.includes("anthropic") || id.includes("claude")) return "anthropic";
  if (id.includes("openai") && !id.includes("chatgpt")) return "openai";
  if (id.includes("google") || id.includes("gemini")) return "google";
  if (id.includes("xai") || id.includes("grok")) return "xai";
  return null;
}

/** Whether this person can sign in with that account here, and whether it is already connected. */
export function accountAvailableQueryOptions(provider: AccountProvider) {
  return queryOptions({
    queryKey: aiKeys.account(provider),
    retry: false,
    queryFn: async (): Promise<{ connected: boolean } | null> => {
      const response = await tryClient(accountPath(provider));
      if (!response.ok) return null;
      const body = (await response.json()) as {
        connected?: boolean;
        email?: string;
      };
      return { connected: body.connected === true };
    },
  });
}

type Login = {
  userCode: string;
  verificationUrl: string;
  pollInterval: number;
};

/** Where an account sign-in stands, in the words the screens use. */
export type SignInPhase =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "waiting"; code: string; url: string }
  | { kind: "connected" }
  | { kind: "expired" }
  | { kind: "cancelled" }
  | { kind: "denied" }
  | { kind: "failed" }
  | { kind: "offline" };

/** A request that never reached the server, as the browser says it: a TypeError from fetch. */
const unreachable = (error: unknown) => !(error instanceof ClientError);

/**
 * The code sign-in for one account: start it, poll it, cancel it. The page shown to the person is
 * the provider's own; the code is the only thing they type there, and the password never reaches
 * this app.
 */
export function useAccountSignIn(
  provider: AccountProvider,
  onConnected?: () => void,
) {
  const [phase, setPhase] = useState<SignInPhase>({ kind: "idle" });
  const login = useRef<Login | null>(null);
  const connected = useRef(onConnected);
  connected.current = onConnected;

  const start = useCallback(async () => {
    setPhase({ kind: "starting" });
    try {
      const body = (await (
        await client(`${accountPath(provider)}/start`, { method: "POST" })
      ).json()) as Login;
      login.current = body;
      setPhase({
        kind: "waiting",
        code: body.userCode,
        url: body.verificationUrl,
      });
    } catch (error) {
      setPhase({ kind: unreachable(error) ? "offline" : "failed" });
    }
  }, [provider]);

  const cancel = useCallback(async () => {
    login.current = null;
    setPhase({ kind: "idle" });
    await tryClient(`${accountPath(provider)}/session`, {
      method: "DELETE",
    }).catch(() => undefined);
  }, [provider]);

  const waiting = phase.kind === "waiting";
  useEffect(() => {
    if (!waiting) return;
    const every = Math.max(1, login.current?.pollInterval ?? 5) * 1000;
    const timer = window.setInterval(() => {
      void tryClient(`${accountPath(provider)}/poll`)
        .then(async (response) => {
          if (!response.ok) throw new ClientError(response.status, "poll");
          const { state } = (await response.json()) as { state: string };
          if (state === "pending") return;
          const next: SignInPhase =
            state === "connected"
              ? { kind: "connected" }
              : state === "expired"
                ? { kind: "expired" }
                : state === "cancelled"
                  ? { kind: "cancelled" }
                  : state === "denied"
                    ? { kind: "denied" }
                    : { kind: "failed" };
          setPhase(next);
          if (next.kind === "connected") connected.current?.();
        })
        .catch((error) =>
          setPhase({ kind: unreachable(error) ? "offline" : "failed" }),
        );
    }, every);
    return () => window.clearInterval(timer);
  }, [waiting, provider]);

  return { phase, start, cancel };
}

/** What testing a key can answer. `unavailable` is a deployment that does not take keys here. */
export type KeyResult =
  | "ok"
  | "bad"
  | "no-balance"
  | "unavailable"
  | "offline"
  | "failed";

/**
 * Saves the key and reads the answer, which is the test: the server checks it with the provider
 * before it keeps it, and never sends it back. The model is the provider's first; the person
 * changes it later.
 */
export async function testKey(
  provider: MyProvider,
  apiKey: string,
): Promise<{ result: KeyResult; models: number }> {
  const model = provider.models[0];
  if (!model) return { result: "unavailable", models: 0 };
  try {
    const response = await tryClient(ME, {
      method: "PUT",
      body: { provider: provider.id, model: model.id, apiKey },
    });
    if (response.ok) return { result: "ok", models: provider.models.length };
    const error = await response
      .json()
      .then((body: { error?: string }) => body.error ?? "")
      .catch(() => "");
    if (response.status === 402) return { result: "no-balance", models: 0 };
    if (response.status === 400 || error === "api_key_required")
      return { result: "bad", models: 0 };
    if (response.status === 502) return { result: "offline", models: 0 };
    if (response.status === 403 || error === "provider_not_available")
      return { result: "unavailable", models: 0 };
    return { result: "failed", models: 0 };
  } catch {
    return { result: "offline", models: 0 };
  }
}

export type KeyVendor = "openai" | "anthropic" | "google" | "xai";

/**
 * Where each provider hands out keys, for the three steps shown before the box. The links go to the
 * provider's own page for making a key; the OpenAI one is the same `server/src/plugins/key-guides.ts`
 * holds. `billing` is where credit is added, for the "no balance" answer.
 */
export const KEY_GUIDES: Record<
  KeyVendor,
  { name: string; model: string; mark: string; keys: string; billing: string }
> = {
  openai: {
    name: "OpenAI",
    model: "GPT",
    mark: "openai",
    keys: "https://platform.openai.com/api-keys",
    billing:
      "https://platform.openai.com/settings/organization/billing/overview",
  },
  anthropic: {
    name: "Anthropic",
    model: "Claude",
    mark: "claude",
    keys: "https://console.anthropic.com/settings/keys",
    billing: "https://console.anthropic.com/settings/billing",
  },
  google: {
    name: "Google",
    model: "Gemini",
    mark: "google-color",
    keys: "https://aistudio.google.com/apikey",
    billing: "https://aistudio.google.com/apikey",
  },
  xai: {
    name: "xAI",
    model: "Grok",
    mark: "xai",
    keys: "https://console.x.ai/team/default/api-keys",
    billing: "https://console.x.ai/team/default/billing",
  },
};
