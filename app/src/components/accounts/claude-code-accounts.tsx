import { IconClipboard, IconLoader2, IconRefresh } from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadingRows } from "@/components/ui/load-state";
import {
  reasonNeedsReconnect,
  reasonText,
} from "@/lib/accounts/claude-reasons";
import { ClientError, tryClient } from "@/lib/client";
import { desktopShell } from "@/lib/desktop/shell";
import {
  Actions,
  ExternalLink,
  PendingDot,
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
  extractStateFromUrl,
  looksLikeOAuthCode,
  OAuthCallbackWaiting,
  readClipboardText,
  useOAuthCallbackRelay,
} from "./oauth-callback-flow";
import { usePendingSlow } from "./use-pending-slow";

/**
 * The Claude Plan, signed in with the official Claude Code CLI.
 *
 * One named account per subscription, each with its own folders on the server. `Conectar` runs
 * `claude auth login` there and shows the page it printed; the person signs in on Anthropic's own
 * page and pastes the code back. Nothing about the credential passes through this screen: the CLI
 * keeps it, and `auth status --json` is what says whether the account is signed in.
 *
 * There is no risk notice here (CEO, 14/11): this is the provider's own sign-in in the provider's
 * own program, the same thing a person does in a terminal, not a re-implementation of it.
 *
 * Choosing the plan is only authorizing it (CEO, 14/11). The screen opens straight into Claude's
 * sign-in: it reuses an account still waiting to be connected, or makes one with a default name
 * (renamed later in the list), and starts `claude auth login` at once. No name to type, no Add, no
 * row to find and Connect. The pasted code stays only for when Claude shows one instead of
 * finishing on its own.
 */

/** "Claude", then "Claude 2", "Claude 3"… whichever is free among the names already listed. */
export function nextClaudeName(taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  if (!used.has("claude")) return "Claude";
  for (let n = 2; ; n += 1) if (!used.has(`claude ${n}`)) return `Claude ${n}`;
}

const base = "/api/me/claude-code";

type Account = {
  id: string;
  label: string;
  email: string | null;
  organization: string | null;
  authMethod: string | null;
  plan: string | null;
  connected: boolean;
  /** The server's own word that the login is gone or empty, so the row says "needs reconnecting". */
  needsReconnect?: boolean;
  reconnectReason?: string | null;
};

type Listed = {
  accounts: Account[];
  installed: boolean;
  executable: string;
};

type Login = {
  id: string;
  accountId: string;
  url: string | null;
  callbackPort?: number | null;
  callbackUrl?: string | null;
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
 * Why a call was refused, in the screen's language.
 *
 * THROUGH `reasonText`, ALWAYS (#467). The server sends a code — `not_signed_in`, `read_failed` —
 * and the sentence for it belongs to this screen; printing `body.message` raw is how a key reached a
 * person. A message that is not a code (a sentence from an older server, or another provider) is
 * passed through as it came.
 */
async function errorOf(response: Response, t: TFunction): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    message?: unknown;
  } | null;
  const said = reasonText(
    t,
    typeof body?.message === "string" ? body.message : null,
  );
  return said ?? t("Couldn't finish that. Try again.");
}

/** The model-account id of a Claude account is `claude-code:<id>`; the Claude routes take `<id>`. */
const stripPrefix = (id: string) => id.replace(/^claude-code:/, "");

/** Whether an account has to be signed in again, by the server's word or by `connected` alone. */
export const claudeNeedsReconnect = (account: Account) =>
  account.needsReconnect === true ||
  !account.connected ||
  reasonNeedsReconnect(account.reconnectReason);

/** What an account is called on screen: its e-mail, or its label when there is none. */
export const claudeShownName = (account: Account) =>
  account.email?.trim() || account.label;

export function ClaudeCodeAccounts({
  onAdded,
  accountId,
  slowAfterMs,
}: {
  onAdded: (label: string) => void;
  /** The account the person pressed Reconnect on: its sign-in opens, not another one's (#467). */
  accountId?: string | null;
  /** How long before "Still connecting…" appears; tests shorten it, the screen uses 20 s. */
  slowAfterMs?: number;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [login, setLogin] = useState<Login | null>(null);
  const [code, setCode] = useState("");
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [codeSending, setCodeSending] = useState(false);
  const [forceCodeMode, setForceCodeMode] = useState(false);
  const slow = usePendingSlow(
    codeSending || login?.status === "code-sent",
    slowAfterMs,
  );
  const hasDesktopShell = Boolean(desktopShell());
  const canUseCallback =
    hasDesktopShell &&
    !forceCodeMode &&
    Boolean(login?.callbackPort && login?.callbackUrl);
  const relay = useOAuthCallbackRelay({
    target: "claude",
    active:
      canUseCallback &&
      Boolean(login) &&
      login?.status !== "done" &&
      login?.status !== "failed" &&
      login?.status !== "cancelled" &&
      login?.status !== "expired" &&
      login?.status !== "code-sent",
    loginId: login?.id ?? null,
    accountId: login?.accountId ?? null,
    port: login?.callbackPort ?? null,
    expectedState: extractStateFromUrl(login?.callbackUrl),
  });
  // The one sign-in this screen starts on its own, and the name of the account it is for.
  const quick = useRef(false);
  const signingIn = useRef<string | null>(null);

  const listed = useQuery({
    queryKey: ["claude-code"],
    queryFn: async (): Promise<Listed> => {
      const response = await tryClient(base);
      if (!response.ok) throw new ClientError(response.status, "claude-code");
      return (await response.json()) as Listed;
    },
    refetchInterval: 5_000,
    retry: false,
  });

  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["claude-code"] }),
    [queryClient],
  );

  // While a sign-in is open, ask where it stands. The server answers when it settles.
  // Pause polling while the tab is hidden and check immediately when the person returns.
  useEffect(() => {
    if (!login || login.status === "done" || login.status === "failed") return;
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
            if (signingIn.current) {
              const name = signingIn.current;
              signingIn.current = null;
              onAdded(name);
            }
          }
          if (body.login.status === "failed")
            setSaid(
              body.login.error === "wrong_account"
                ? t(
                    "You signed in with another Claude account. Sign out of claude.ai, sign in with this row's e-mail and try again.",
                  )
                : t(
                    "Claude Code didn't confirm the sign-in. Start again and paste the whole code.",
                  ),
            );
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
        // A reconnect: the server opens a new sign-in instead of trusting what is on disk.
        ...(claudeNeedsReconnect(account) ? { body: { reconnect: true } } : {}),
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
        /*
         * "ALREADY CONNECTED" IS ONLY TRUE FOR AN ACCOUNT THAT IS (#467). The server can answer it
         * for an account whose login was emptied; the row above still says it needs reconnecting,
         * and saying the opposite sends the person in a circle. The list is what they just read.
         */
        setSaid(
          claudeNeedsReconnect(account)
            ? t("Claude didn't confirm this account. Try signing in again.")
            : t("This account is already connected."),
        );
        void refresh();
        return;
      }
      setForceCodeMode(false);
      setLogin(body.login);
    } catch {
      setSaid(t("Couldn't reach Claude Code. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (override?: string) => {
    const value = (override ?? code).trim();
    if (!login || !value) return;
    setBusy(true);
    setCodeSending(true);
    setSaid(null);
    try {
      const response = await tryClient(
        `${base}/${login.accountId}/login/${login.id}/code`,
        { method: "POST", body: { code: value } },
      );
      if (!response.ok) {
        /*
         * THE SCREEN'S OWN SENTENCE, NOT THE SERVER'S (#573). The route answers in Portuguese, and
         * this screen also speaks English; what the person needs to know is what to do next.
         */
        setSaid(
          t(
            "The code wasn't accepted. Generate a new one in Claude and paste it again.",
          ),
        );
        return;
      }
      setCode("");
      setLogin({ ...login, status: "code-sent" });
    } finally {
      setBusy(false);
      setCodeSending(false);
    }
  };

  const cancel = async () => {
    await relay.stop();
    if (login)
      await tryClient(`${base}/${login.accountId}/login/${login.id}`, {
        method: "DELETE",
      }).catch(() => undefined);
    setForceCodeMode(false);
    setLogin(null);
  };

  /*
   * ANOTHER ACCOUNT IS A SIGN-IN, NOT A NAME (CEO, 13/12). The old form asked for a name, made an
   * empty account and closed the sheet as if it were added: the list then showed a row nobody had
   * signed in to. The account gets the next free name (renamed later in the list) and Claude's
   * sign-in opens at once; the sheet closes only when Claude confirms it.
   */
  const addAnother = async () => {
    setBusy(true);
    setSaid(null);
    try {
      const accounts = listed.data?.accounts ?? [];
      const target =
        accounts.find((account) => !account.connected) ??
        (await create(
          nextClaudeName(accounts.map((account) => account.label)),
        ));
      if (!target) return;
      signingIn.current = target.label;
      void refresh();
      await connect(target);
    } catch {
      setSaid(t("Couldn't finish that. Try again."));
    } finally {
      setBusy(false);
    }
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

  /*
   * Claude Code often finishes the sign-in on its own, through its local callback, and Claude's page
   * then says "you can close this window" without showing any code. The login flow keeps waiting for
   * a pasted code, so the account list is what knows: once the account being signed in reads as
   * connected, the sign-in is over (CEO, 14/11: "I accept on the site and nothing happens").
   */
  const connectedNow = (listed.data?.accounts ?? []).some(
    (account) => account.id === login?.accountId && account.connected,
  );
  useEffect(() => {
    if (!connectedNow || !login || login.status === "done") return;
    const finished = login;
    setLogin({ ...finished, status: "done" });
    setSaid(t("Connected."));
    // Ends the CLI still waiting for a code; the credential is already saved.
    void tryClient(`${base}/${finished.accountId}/login/${finished.id}`, {
      method: "DELETE",
    }).catch(() => undefined);
    const name = signingIn.current;
    signingIn.current = null;
    if (name) onAdded(name);
  }, [connectedNow, login, onAdded, t]);

  // Straight into Claude's sign-in, once, as soon as the screen knows Claude Code is here.
  const ready = listed.data?.installed === true;
  // biome-ignore lint/correctness/useExhaustiveDependencies: starts once, when Claude Code is known to be installed
  useEffect(() => {
    if (!ready || quick.current) return;
    quick.current = true;
    const accounts = listed.data?.accounts ?? [];
    void (async () => {
      const wanted = accountId ? stripPrefix(accountId) : null;
      // A reconnect opens THE account that was pressed; with none named, the first one waiting.
      const target = wanted
        ? accounts.find((account) => account.id === wanted)
        : (accounts.find((account) => !account.connected) ??
          (await create(
            nextClaudeName(accounts.map((account) => account.label)),
          )));
      if (!target) {
        if (wanted) setSaid(t("This account is no longer in the list."));
        return;
      }
      signingIn.current = target.label;
      void refresh();
      await connect(target);
    })();
  }, [ready]);

  if (listed.isPending) return <LoadingRows rows={2} />;

  /*
   * A FAILED READ IS NOT "NOT INSTALLED". #253: the route was missing from the server, answered
   * 404, and this screen said Claude was "not ready" — a runtime state nobody could act on — while
   * the account list was simply unreachable. The error gets its own sentence and a retry; the
   * installed=false state keeps the sentence below.
   */
  if (listed.isError)
    return (
      <>
        <p className="mb-4 max-w-[46ch] text-base text-muted-foreground">
          {t("Couldn't load Claude Code accounts. Try again.")}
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
          {t("Claude isn't ready in this Turno yet. Try again in a moment.")}
        </p>
        {/*
         * ONE PLAIN SENTENCE AND A RETRY (CEO, 15/11: "não deve ter esse tipo de mensagem"). The
         * server ships the CLI itself, so this state is a runtime that has not come up yet; telling
         * the person to install anything, or who should, is not an action they can take.
         */}
        <Actions>
          <Primary onClick={() => void listed.refetch()} type="button">
            {t("Try again")}
          </Primary>
        </Actions>
      </>
    );

  if (login && login.status !== "done" && login.status !== "failed") {
    const useCallbackView =
      canUseCallback &&
      relay.status !== "unavailable" &&
      login.status !== "code-sent";
    if (useCallbackView)
      return (
        <OAuthCallbackWaiting
          actionLabel={t("Authorize in Claude")}
          description={t("Authorize Turno on the Claude page.")}
          disabled={busy}
          error={said}
          onCancel={() => void cancel()}
          onUseCode={() => {
            void relay.stop();
            setForceCodeMode(true);
          }}
          openingLabel={t("Opening Claude Code…")}
          relayReady={relay.status === "ready"}
          url={relay.status === "ready" ? (login.callbackUrl ?? null) : null}
        />
      );
    return (
      <>
        <p className="mb-4 max-w-[46ch] text-base text-muted-foreground">
          {t(
            "Authorize Turno on the Claude page. If it shows a code, paste it here.",
          )}
        </p>
        <Actions>
          {login.url ? (
            <ExternalLink href={login.url}>
              {t("Authorize in Claude")} ↗
            </ExternalLink>
          ) : (
            <span className="text-base text-muted-foreground" role="status">
              {t("Opening Claude Code…")}
            </span>
          )}
        </Actions>
        {login.status === "code-sent" ? (
          <p
            className="mt-5 flex items-center gap-3 text-base text-muted-foreground"
            role="status"
          >
            <PendingDot />
            {slow ? t("Still connecting…") : t("Confirming with Claude Code…")}
          </p>
        ) : (
          <>
            <label
              className="mt-5 mb-1.5 block text-sm font-medium"
              htmlFor="claude-code-pasted"
            >
              {t("Paste the code shown")}
            </label>
            <div className="mb-4 flex max-w-[460px] flex-wrap items-center gap-2">
              <Input
                aria-label={t("Paste the code shown")}
                autoComplete="off"
                className="min-w-[180px] flex-1"
                disabled={busy}
                id="claude-code-pasted"
                onChange={(event) => setCode(event.target.value)}
                onPaste={(event) => {
                  const text = event.clipboardData.getData("text").trim();
                  if (!looksLikeOAuthCode(text)) return;
                  event.preventDefault();
                  setCode(text);
                  void submit(text);
                }}
                value={code}
              />
              <Secondary
                disabled={busy}
                onClick={() => {
                  void readClipboardText().then((text) => {
                    if (!text) {
                      document.getElementById("claude-code-pasted")?.focus();
                      return;
                    }
                    setCode(text);
                    if (looksLikeOAuthCode(text)) {
                      void submit(text);
                    }
                  });
                }}
                type="button"
              >
                <IconClipboard aria-hidden="true" className="size-4" />
                {t("Paste")}
              </Secondary>
              <Primary
                aria-busy={busy}
                disabled={busy || code.trim().length === 0}
                onClick={() => void submit()}
              >
                {busy ? (
                  <>
                    <IconLoader2
                      aria-hidden="true"
                      className="size-4 motion-safe:animate-spin"
                    />
                    {t("Connecting…")}
                  </>
                ) : (
                  t("Send code")
                )}
              </Primary>
            </div>
          </>
        )}
        {said ? (
          <p className="mb-4 text-sm text-destructive" role="alert">
            {said}
          </p>
        ) : null}
        {busy && slow ? (
          <p className="mb-4 text-sm text-muted-foreground" role="status">
            {t("Still connecting…")}
          </p>
        ) : null}
        <Actions>
          <TextLink
            className="disabled:pointer-events-none disabled:opacity-50"
            disabled={busy}
            onClick={() => void cancel()}
          >
            {t("Cancel")}
          </TextLink>
        </Actions>
      </>
    );
  }

  return (
    <>
      {(data.accounts ?? []).length === 0 ? (
        <p className="mb-4 max-w-[46ch] text-base text-muted-foreground">
          {t("No Claude account connected yet. Sign in with your Claude plan.")}
        </p>
      ) : (
        <div className="mb-5 overflow-hidden rounded-2xl border border-border bg-card">
          <ul className="m-0 list-none p-0">
            {(data.accounts ?? []).map((account, index) => (
              <ClaudeAccountRow
                account={account}
                busy={busy}
                index={index}
                key={account.id}
                onConnect={() => {
                  signingIn.current = account.label;
                  void connect(account);
                }}
                onDisconnect={() => void disconnect(account)}
                onListChanged={() => void refresh()}
                onRemove={() => remove(account)}
              />
            ))}
          </ul>
        </div>
      )}
      <Actions>
        <Primary
          aria-busy={busy}
          disabled={busy}
          onClick={() => void addAnother()}
          type="button"
        >
          {(data.accounts ?? []).length === 0
            ? t("Sign in with Claude")
            : t("Sign in with another Claude account")}
        </Primary>
      </Actions>
      {said ? (
        <p className="mt-4 text-sm text-muted-foreground" role="status">
          {said}
        </p>
      ) : null}
    </>
  );
}

/** One named account, drawn by the same row every provider uses. */
function ClaudeAccountRow({
  account,
  busy,
  index,
  onConnect,
  onDisconnect,
  onRemove,
  onListChanged,
}: {
  account: Account;
  busy: boolean;
  index: number;
  /** Re-read the list, for an answer that changed what the row says about its login. */
  onListChanged: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onRemove: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const needsReconnect = claudeNeedsReconnect(account);
  // The server's code for why, in the screen's language; what Reconnect then does is said with it.
  const reconnectText = reasonText(t, account.reconnectReason);
  // What "Refresh usage" found, in words, under the row: a result or the error, never silence.
  const [note, setNote] = useState<{
    text: string;
    tone: "ok" | "error";
  } | null>(null);
  const usage = useQuery({
    queryKey: ["claude-code-usage", account.id],
    queryFn: async (): Promise<Usage | null> => {
      const response = await tryClient(
        `/api/me/claude-code/${account.id}/usage`,
      );
      if (!response.ok) throw new Error(await errorOf(response, t));
      return ((await response.json()) as { usage: Usage }).usage;
    },
    enabled: account.connected && !needsReconnect,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const windows = usage.data?.windows ?? [];
  /*
   * A NOTE IS ABOUT ONE ACCOUNT AT ONE MOMENT, and it goes when the account is fine again (#467).
   * Every message here is `reasonText`'s: the server sends a code, and a code printed as a sentence
   * is how `read_failed` reached a person. A refusal that is about the login also changes the row,
   * so the list is re-read and the badge and the reason move with it.
   */
  const refreshUsage = async () => {
    setNote(null);
    const result = await usage.refetch();
    if (result.isError) {
      const said =
        result.error instanceof Error && result.error.message
          ? result.error.message
          : null;
      // `errorOf` already went through `reasonText`; anything else is the general sentence.
      setNote({
        text:
          reasonText(t, said) ??
          t("Couldn't read this account's usage. Try again."),
        tone: "error",
      });
      return;
    }
    if ((result.data?.windows ?? []).length > 0) {
      setNote({ text: t("Usage updated."), tone: "ok" });
      return;
    }
    const reason = result.data?.unavailableReason;
    if (reasonNeedsReconnect(reason)) {
      // The list this screen reads, so the badge and the reason move with the answer.
      onListChanged();
    }
    setNote({
      text: reasonText(t, reason) ?? t("No usage data for this account"),
      tone: "error",
    });
  };
  /*
   * THE MENU CARRIES NO "RECONNECT" (#467). The button is on the row, where somebody who needs it
   * sees it without opening anything; two ways to one action is one of them pretending to be a
   * choice. "Refresh usage" also goes while the login is gone: it cannot read a usage for an
   * account that has to sign in again, and all it did was replace the reason with "try again".
   */
  const menu: AccountMenuItem[] = [
    ...(needsReconnect
      ? []
      : [
          { label: t("Disconnect"), onSelect: onDisconnect },
          { label: t("Refresh usage"), onSelect: () => void refreshUsage() },
        ]),
  ];
  const usageCell = needsReconnect ? null : (
    <UsageCell
      markId="anthropic"
      name={t("Claude")}
      reading={usage.isPending}
      reason={reasonText(t, usage.data?.unavailableReason)}
      windows={windows}
    />
  );
  return (
    <AccountRow
      actions={
        <>
          {/*
           * RECONNECT IS A BUTTON ON THE ROW (#467). "Use Reconnect" was a sentence in the usage
           * column with no button anywhere near it: the only control was inside the "…", which is
           * where somebody who does not know the product looks last.
           */}
          {needsReconnect ? (
            /* THE ACTION, WITH ITS WORD: "Reconnect" on the row, not hidden in the "…". */
            <Button
              disabled={busy}
              onClick={onConnect}
              size="sm"
              type="button"
              variant="outline"
            >
              <IconRefresh aria-hidden="true" />
              {t("Reconnect")}
            </Button>
          ) : null}
          <AccountActions
            busy={busy}
            menu={menu}
            moveDownReason={t(
              "Claude accounts are managed by Claude Code and cannot be reordered.",
            )}
            moveUpReason={t(
              "Claude accounts are managed by Claude Code and cannot be reordered.",
            )}
            name={claudeShownName(account)}
            onRemove={onRemove}
          />
        </>
      }
      identifier={account.email?.trim() ? account.label : null}
      index={index}
      kind="plan"
      name={
        /*
         * THE ADDRESS WRAPS RATHER THAN LOSES ITS END (#467). The row is a 520 px side panel, and a
         * bordered action beside the usage column left the name about eighteen characters wide: it
         * read "ana@examp…", which is precisely the half of the address that says WHICH account the
         * person has to reconnect. Two lines of a complete e-mail beat one line of a guess.
         */
        <b className="block break-words text-[15px] font-medium">
          {claudeShownName(account)}
        </b>
      }
      status={<AccountStatusChip state={needsReconnect ? "reconnect" : "ok"} />}
      usage={
        usageCell || note || (needsReconnect && reconnectText) ? (
          <>
            {usageCell}
            {/*
             * THE REASON STAYS WITH OR WITHOUT A NOTE (#467): hidden the moment anything else had
             * been said, a refresh that failed left "try again" over an account whose login is
             * gone, and the sentence the person needed was the one that disappeared.
             */}
            {needsReconnect && reconnectText ? (
              <p className="text-xs text-muted-foreground">{reconnectText}</p>
            ) : null}
            {note ? (
              <p
                className={
                  note.tone === "error"
                    ? "text-xs text-destructive"
                    : "text-xs text-muted-foreground"
                }
                role={note.tone === "error" ? "alert" : "status"}
              >
                {note.text}
              </p>
            ) : null}
          </>
        ) : undefined
      }
    />
  );
}
