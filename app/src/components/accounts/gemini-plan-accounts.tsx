import { IconClipboard, IconLoader2 } from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { LoadingRows } from "@/components/ui/load-state";
import { ClientError, tryClient } from "@/lib/client";
import { desktopShell } from "@/lib/desktop/shell";
import { deviceHere } from "@/lib/device";
import {
  Actions,
  ExternalLink,
  Primary,
  Secondary,
  TextLink,
} from "../first-run/parts";
import {
  AccountActions,
  type AccountMenuItem,
  AccountRow,
  AccountStatusChip,
  UsageCell,
} from "./account-row";
import {
  looksLikeOAuthCallbackUrl,
  readClipboardText,
} from "./oauth-callback-flow";

/**
 * The Gemini Plan, signed in with the official Google program (Antigravity CLI).
 *
 * Choosing the plan is only authorizing it (CEO, 04/12): this screen opens straight into Google's
 * own sign-in. It reuses an account still waiting to be connected, or makes one with a default
 * name, and asks the server to start the CLI's login at once. The CLI opens Google through a
 * loopback callback and saves the credential itself, so there is no code to paste back — the
 * screen shows the page Google printed and polls until the CLI says the account is connected.
 *
 * There is no risk notice and no name to type: this is the provider's own sign-in in the provider's
 * own program, the same thing a person does in a terminal. The Google page is never rebuilt here;
 * the URL is the CLI's.
 *
 * THE PLAN RUNS A WHOLE AGENT. Like Claude's, the models belong to the Bot and never to a single
 * conversation (see `antigravity-plan-models.ts`), so this screen only manages the accounts.
 */

/** "Gemini", then "Gemini 2", "Gemini 3"… whichever is free among the names already listed. */
export function nextGeminiName(taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  if (!used.has("gemini")) return "Gemini";
  for (let n = 2; ; n += 1) if (!used.has(`gemini ${n}`)) return `Gemini ${n}`;
}

const base = "/api/me/antigravity-plan";

type Account = {
  id: string;
  label: string;
  email: string | null;
  plan: string | null;
  connected: boolean;
  /** The server's own word that the saved login is gone, so the row offers Reconnect. */
  needsReconnect?: boolean;
  reconnectReason?: string | null;
};

type Listed = {
  accounts: Account[];
  installed: boolean;
  executable: string | null;
  version: string;
};

type Login = {
  id: string;
  accountId: string;
  url: string | null;
  callbackPort?: number | null;
  status:
    | "starting"
    | "authorize"
    | "code-sent"
    | "done"
    | "failed"
    | "cancelled"
    | "expired";
  expiresAt: string;
  error: string | null;
};

type Usage = {
  plan: string | null;
  windows: Array<{
    key: "session" | "week" | "week_model" | "month" | "other";
    usedPercent: number | null;
    resetAt: string | null;
  }>;
  details: string[];
  unavailableReason: string | null;
};

/**
 * Why the server refused, in the screen's language.
 *
 * The route answers with a code and a Portuguese sentence. Printing the sentence raw would show
 * Portuguese in an English screen, so the screen owns the words and falls back to the generic one.
 */
async function errorOf(response: Response, t: TFunction): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    error?: unknown;
  } | null;
  const code = typeof body?.error === "string" ? body.error : "";
  if (code === "antigravity_not_installed")
    return t("The Google sign-in program isn't ready yet. Try again.");
  if (
    code === "antigravity_download_host_refused" ||
    code === "antigravity_download_failed" ||
    code === "antigravity_binary_hash_mismatch" ||
    code === "antigravity_archive_hash_mismatch"
  )
    return t(
      "The download didn't finish or didn't come from Google. Try again.",
    );
  if (code === "account_not_found")
    return t("This account is no longer in the list.");
  if (code === "login_in_progress")
    return t(
      "A sign-in is already open for this account. Finish or cancel it.",
    );
  return t("Couldn't finish that. Try again.");
}

/** The sentence for a login that settled without connecting. */
function loginFailure(login: Login, t: TFunction): string {
  if (login.status === "cancelled") return t("The sign-in was cancelled.");
  if (login.status === "expired") return t("The sign-in expired. Start again.");
  if (login.error === "authentication_required")
    return t(
      "Google didn't confirm the sign-in. Start again and approve the authorization on the Google page.",
    );
  if (login.error === "no_url")
    return t("Couldn't open the Google page. Try again.");
  return t(
    "Google didn't confirm the sign-in. Start again and approve the authorization on the Google page.",
  );
}

export function GeminiPlanAccounts({
  onAdded,
  accountId,
}: {
  onAdded: (label: string) => void;
  /** The account the person pressed Reconnect on: its sign-in opens, not another one's. */
  accountId?: string | null;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [login, setLogin] = useState<Login | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [relayError, setRelayError] = useState<string | null>(null);
  const [showManualCallback, setShowManualCallback] = useState(false);
  const [manualCallbackUrl, setManualCallbackUrl] = useState("");
  const [submittingCallback, setSubmittingCallback] = useState(false);
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState(false);
  // The one sign-in this screen starts on its own, and the name of the account it is for.
  const quick = useRef(false);
  const signingIn = useRef<string | null>(null);

  const listed = useQuery({
    queryKey: ["gemini-plan"],
    queryFn: async (): Promise<Listed> => {
      const response = await tryClient(base);
      if (!response.ok) throw new ClientError(response.status, "gemini-plan");
      return (await response.json()) as Listed;
    },
    refetchInterval: 5_000,
    retry: false,
  });

  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["gemini-plan"] }),
    [queryClient],
  );

  // Inside Turno for Mac (container), ask the host shell to open an ephemeral loopback relay on
  // `127.0.0.1:<callbackPort>` so Google's redirect reaches the CLI inside the container (#77).
  useEffect(() => {
    const shell = desktopShell();
    if (!shell || !login?.callbackPort) {
      setRelayError(null);
      return;
    }
    if (
      login.status !== "starting" &&
      login.status !== "authorize" &&
      login.status !== "code-sent"
    ) {
      setRelayError(null);
      void shell
        .invoke("stop_antigravity_callback_relay", { loginId: login.id })
        .catch(() => undefined);
      return;
    }
    let active = true;
    setRelayError(null);
    setShowManualCallback(false);
    void shell
      .invoke("start_antigravity_callback_relay", {
        port: login.callbackPort,
        accountId: login.accountId,
        loginId: login.id,
      })
      .catch(() => {
        if (!active) return;
        setRelayError(
          t("Couldn't open the sign-in callback on this computer. Try again."),
        );
      });
    return () => {
      active = false;
      void shell
        .invoke("stop_antigravity_callback_relay", { loginId: login.id })
        .catch(() => undefined);
    };
  }, [login?.id, login?.accountId, login?.callbackPort, login?.status, t]);

  const submitManualCallback = async (override?: string) => {
    if (!login) return;
    const raw = (override ?? manualCallbackUrl).trim();
    if (!raw) return;
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      setSaid(
        t("Paste the full address from the browser bar after signing in."),
      );
      return;
    }
    setSubmittingCallback(true);
    setSaid(null);
    try {
      const response = await tryClient(
        `${base}/${login.accountId}/login/${login.id}/callback`,
        {
          method: "POST",
          body: {
            path: parsed.pathname || "/auth/callback",
            query: parsed.search.replace(/^\?/, ""),
          },
        },
      );
      if (!response.ok) {
        setSaid(await errorOf(response, t));
        setShowManualCallback(true);
        return;
      }
      setManualCallbackUrl("");
      setRelayError(null);
      setShowManualCallback(false);
    } catch {
      setSaid(t("Couldn't finish that. Try again."));
    } finally {
      setSubmittingCallback(false);
    }
  };

  // While a sign-in is open, ask where it stands: the CLI finishes it on its own.
  // Pause polling while the tab is hidden and check immediately when the person returns.
  useEffect(() => {
    if (!login || login.status === "done" || login.status === "failed") return;
    if (login.status === "cancelled" || login.status === "expired") return;
    const poll = () => {
      if (document.hidden) return;
      void tryClient(`${base}/${login.accountId}/login/${login.id}`)
        .then(async (response) => {
          if (!response.ok) return;
          const body = (await response.json()) as { login: Login };
          setLogin(body.login);
          if (body.login.status === "done") {
            setSaid(t("Connected."));
            void refresh();
            const name = signingIn.current;
            signingIn.current = null;
            if (name) onAdded(name);
          }
          if (
            body.login.status === "failed" ||
            body.login.status === "cancelled" ||
            body.login.status === "expired"
          ) {
            signingIn.current = null;
            setSaid(loginFailure(body.login, t));
          }
        })
        .catch(() => undefined);
    };
    const timer = window.setInterval(poll, 2_000);
    const onVisibility = () => {
      if (!document.hidden) poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [login, refresh, t, onAdded]);

  const connect = async (account: Account) => {
    setBusy(true);
    setSaid(null);
    try {
      const response = await tryClient(`${base}/${account.id}/login`, {
        method: "POST",
        // A reconnect: a fresh sign-in instead of trusting a login the server says is gone.
        ...(account.needsReconnect ? { body: { reconnect: true } } : {}),
      });
      if (!response.ok) {
        setSaid(await errorOf(response, t));
        return;
      }
      const body = (await response.json()) as {
        connected?: boolean;
        login: Login;
      };
      if (body.connected) {
        setSaid(
          account.needsReconnect
            ? t("Google didn't confirm this account. Try signing in again.")
            : t("This account is already connected."),
        );
        void refresh();
        return;
      }
      setLogin(body.login);
    } catch {
      setSaid(t("Couldn't reach the Google sign-in. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (login)
      await tryClient(`${base}/${login.accountId}/login/${login.id}`, {
        method: "DELETE",
      }).catch(() => undefined);
    setLogin(null);
  };

  const disconnect = async (account: Account) => {
    setBusy(true);
    setSaid(null);
    try {
      const response = await tryClient(`${base}/${account.id}/logout`, {
        method: "POST",
      });
      if (!response.ok) {
        setSaid(await errorOf(response, t));
        return;
      }
      void refresh();
    } catch {
      setSaid(t("Couldn't finish that. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (account: Account) => {
    setBusy(true);
    setSaid(null);
    try {
      const response = await tryClient(`${base}/${account.id}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const message = await errorOf(response, t);
        setSaid(message);
        throw new Error(message);
      }
      void refresh();
    } catch (error) {
      if (!(error instanceof Error && error.message)) {
        setSaid(t("Couldn't finish that. Try again."));
      }
      throw error;
    } finally {
      setBusy(false);
    }
  };

  const create = async (name: string): Promise<Account | null> => {
    const response = await tryClient(base, {
      method: "POST",
      body: { label: name },
    });
    if (!response.ok) {
      setSaid(await errorOf(response, t));
      return null;
    }
    return ((await response.json()) as { account: Account }).account;
  };

  const install = async () => {
    setInstalling(true);
    setSaid(null);
    try {
      const response = await tryClient(`${base}/install`, { method: "POST" });
      if (!response.ok) {
        setSaid(await errorOf(response, t));
        return;
      }
      await refresh();
    } catch {
      setSaid(t("Couldn't finish that. Try again."));
    } finally {
      setInstalling(false);
    }
  };

  // Straight into Google's sign-in, once, as soon as the screen knows the program is here.
  const ready = listed.data?.installed === true;
  // biome-ignore lint/correctness/useExhaustiveDependencies: starts once, when the program is known to be installed
  useEffect(() => {
    if (!ready || quick.current) return;
    quick.current = true;
    const accounts = listed.data?.accounts ?? [];
    void (async () => {
      const target = accountId
        ? accounts.find((account) => account.id === accountId)
        : (accounts.find((account) => !account.connected) ??
          (await create(
            nextGeminiName(accounts.map((account) => account.label)),
          )));
      if (!target) {
        if (accountId) setSaid(t("This account is no longer in the list."));
        return;
      }
      signingIn.current = target.label;
      void refresh();
      await connect(target);
    })();
  }, [ready]);

  if (listed.isPending) return <LoadingRows rows={2} />;

  // A failed read is its own state: the account list is unreachable, not the program missing.
  if (listed.isError)
    return (
      <>
        <p className="mb-4 max-w-[46ch] text-base text-muted-foreground">
          {t("Couldn't load Gemini accounts. Try again.")}
        </p>
        <Actions>
          <Primary onClick={() => void listed.refetch()} type="button">
            {t("Try again")}
          </Primary>
        </Actions>
      </>
    );

  const data = listed.data;

  if (!data?.installed)
    return (
      <>
        <p className="mb-4 max-w-[46ch] text-base text-muted-foreground">
          {t(
            "The official Google program isn't ready in this Turno yet. Download it once to sign in with your plan.",
          )}
        </p>
        <Actions>
          <Primary
            disabled={installing}
            onClick={() => void install()}
            type="button"
          >
            {installing ? t("Downloading…") : t("Download the Google program")}
          </Primary>
        </Actions>
        {said ? (
          <p className="mt-4 text-sm text-muted-foreground" role="status">
            {said}
          </p>
        ) : null}
      </>
    );

  if (
    login &&
    (login.status === "starting" ||
      login.status === "authorize" ||
      login.status === "code-sent")
  ) {
    // On a phone browser (iOS/Android), there is no local loopback relay to catch Google's
    // localhost redirect automatically: show the paste-address field up front with clear copy.
    const family = deviceHere().family;
    const isPhoneWithoutRelay =
      !desktopShell() && (family === "ios" || family === "android");
    return (
      <>
        <p className="mb-4 max-w-[46ch] text-base text-muted-foreground">
          {isPhoneWithoutRelay
            ? t(
                "Authorize Turno on the Google page. When the browser shows a localhost connection error, copy that full address from the bar and paste it below.",
              )
            : t(
                "Authorize Turno on the Google page. The official Google program finishes the sign-in on its own.",
              )}
        </p>
        <Actions>
          {login.url ? (
            <ExternalLink href={login.url}>
              {t("Authorize in Google")} ↗
            </ExternalLink>
          ) : (
            <span className="text-base text-muted-foreground" role="status">
              {t("Opening Google…")}
            </span>
          )}
        </Actions>
        {isPhoneWithoutRelay || relayError || showManualCallback ? (
          <>
            {relayError ? (
              <p
                className="mt-5 max-w-[46ch] text-sm text-destructive"
                role="alert"
              >
                {relayError}
              </p>
            ) : null}
            <label
              className="mt-5 mb-1.5 block text-sm font-medium"
              htmlFor="gemini-plan-redirect"
            >
              {t("Paste the address the browser opened")}
            </label>
            <p className="mb-2 max-w-[46ch] text-sm text-muted-foreground">
              {t(
                "If the browser showed an error or a localhost page that couldn't connect, copy that full address.",
              )}
            </p>
            <div className="mb-4 flex max-w-[460px] flex-wrap items-center gap-2">
              <Input
                aria-label={t("Paste the address the browser opened")}
                autoComplete="off"
                disabled={submittingCallback}
                id="gemini-plan-redirect"
                className="min-w-[180px] flex-1"
                onChange={(event) => setManualCallbackUrl(event.target.value)}
                onPaste={(event) => {
                  const text = event.clipboardData.getData("text").trim();
                  if (!looksLikeOAuthCallbackUrl(text)) return;
                  event.preventDefault();
                  setManualCallbackUrl(text);
                  void submitManualCallback(text);
                }}
                placeholder="http://localhost:…"
                type="url"
                value={manualCallbackUrl}
              />
              <Secondary
                disabled={submittingCallback}
                onClick={() => {
                  void readClipboardText().then((text) => {
                    if (!text) {
                      document.getElementById("gemini-plan-redirect")?.focus();
                      return;
                    }
                    setManualCallbackUrl(text);
                    if (looksLikeOAuthCallbackUrl(text)) {
                      void submitManualCallback(text);
                    }
                  });
                }}
                type="button"
              >
                <IconClipboard aria-hidden="true" className="size-4" />
                {t("Paste")}
              </Secondary>
              <Primary
                aria-busy={submittingCallback}
                disabled={submittingCallback || !manualCallbackUrl.trim()}
                onClick={() => void submitManualCallback()}
                type="button"
              >
                {submittingCallback ? (
                  <>
                    <IconLoader2
                      aria-hidden="true"
                      className="size-4 motion-safe:animate-spin"
                    />
                    {t("Connecting…")}
                  </>
                ) : (
                  t("Finish sign-in")
                )}
              </Primary>
            </div>
          </>
        ) : (
          <p className="mt-5 text-sm">
            <TextLink onClick={() => setShowManualCallback(true)}>
              {t("Sign-in didn't come back? Paste the address")}
            </TextLink>
          </p>
        )}
        {said ? (
          <p className="mb-4 text-sm text-destructive" role="alert">
            {said}
          </p>
        ) : null}
        <Actions>
          <TextLink onClick={() => void cancel()}>{t("Cancel")}</TextLink>
        </Actions>
      </>
    );
  }

  return (
    <>
      {(data.accounts ?? []).length === 0 ? (
        <p className="mb-4 max-w-[46ch] text-base text-muted-foreground">
          {t(
            "No Gemini account yet. Connect your Google AI Pro or Ultra plan to use it here.",
          )}
        </p>
      ) : (
        <div className="mb-5 overflow-hidden rounded-2xl border border-border bg-card">
          <ul className="m-0 list-none p-0">
            {(data.accounts ?? []).map((account, index) => (
              <GeminiAccountRow
                account={account}
                busy={busy}
                index={index}
                key={account.id}
                onConnect={() => void connect(account)}
                onDisconnect={() => void disconnect(account)}
                onRemove={() => remove(account)}
              />
            ))}
          </ul>
        </div>
      )}
      {said ? (
        <p className="mt-4 text-sm text-muted-foreground" role="status">
          {said}
        </p>
      ) : null}
    </>
  );
}

/** One named account, drawn by the same row every provider uses. */
function GeminiAccountRow({
  account,
  busy,
  index,
  onConnect,
  onDisconnect,
  onRemove,
}: {
  account: Account;
  busy: boolean;
  index: number;
  onConnect: () => void;
  onDisconnect: () => void;
  onRemove: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const needsReconnect = account.needsReconnect === true || !account.connected;
  const usage = useQuery({
    queryKey: ["gemini-plan-usage", account.id],
    queryFn: async (): Promise<Usage | null> => {
      const response = await tryClient(`${base}/${account.id}/usage`);
      if (!response.ok) return null;
      return ((await response.json()) as { usage: Usage }).usage;
    },
    enabled: account.connected && !needsReconnect,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const windows = usage.data?.windows ?? [];
  const menu: AccountMenuItem[] = needsReconnect
    ? [{ label: t("Reconnect"), onSelect: onConnect }]
    : account.connected
      ? [
          { label: t("Disconnect"), onSelect: onDisconnect },
          { label: t("Refresh usage"), onSelect: () => void usage.refetch() },
        ]
      : [{ label: t("Connect"), onSelect: onConnect }];
  return (
    <AccountRow
      actions={
        <AccountActions
          busy={busy}
          menu={menu}
          moveDownReason={t(
            "Gemini accounts are managed by the Google program and cannot be reordered.",
          )}
          moveUpReason={t(
            "Gemini accounts are managed by the Google program and cannot be reordered.",
          )}
          name={account.label}
          onRemove={onRemove}
        />
      }
      identifier={account.email}
      index={index}
      kind="plan"
      name={
        <b className="block truncate text-[15px] font-medium">
          {account.label}
        </b>
      }
      status={
        <AccountStatusChip
          label={
            account.connected
              ? t("Account connected")
              : t("Account not connected")
          }
          state={account.connected ? "ok" : "check"}
        />
      }
      usage={
        <UsageCell
          markId="gemini"
          name={t("Gemini")}
          reading={account.connected && !needsReconnect && usage.isPending}
          reason={
            needsReconnect
              ? t("Connect this account to read its usage.")
              : usage.data?.unavailableReason
          }
          windows={windows}
        />
      }
    />
  );
}

/** The provider this screen belongs to, so the flow knows which path to draw. */
export const GEMINI_SUBSCRIPTION_PROVIDER = "antigravity-plan";
