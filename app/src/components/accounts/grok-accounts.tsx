import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadingRows } from "@/components/ui/load-state";
import { ClientError, tryClient } from "@/lib/client";
import { Actions, ExternalLink, Primary, TextLink } from "../first-run/parts";
import {
  AccountActions,
  type AccountMenuItem,
  AccountRow,
  AccountStatusChip,
  UsageCell,
} from "./account-row";

/**
 * The xAI Plan, signed in with the official `grok` CLI.
 *
 * Choosing the plan is only authorizing it (CEO, 14/11, and again for xAI on 15/11): this screen
 * opens straight into xAI's own device sign-in. It reuses an account still waiting to be connected,
 * or makes one with a default name, and runs `grok login --device-auth` at once. The person opens
 * the page, types the short code and approves; the CLI polls and saves the credential itself, so
 * there is no code to paste back — unlike the Claude screen, which still needs it.
 *
 * There is no risk notice and no name to type: this is the provider's own sign-in in the provider's
 * own program, the same thing a person does in a terminal.
 *
 * THE RING IS WEEKLY AND ONLY WEEKLY. xAI publishes one shared weekly pool for the subscription and
 * no absolute number; there is no 5-hour window and there is nothing to draw beside the week. A read
 * that fails shows "usage not available" with the reason, never a ring at 0%.
 */

/** "Grok", then "Grok 2", "Grok 3"… whichever is free among the names already listed. */
export function nextGrokName(taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  if (!used.has("grok")) return "Grok";
  for (let n = 2; ; n += 1) if (!used.has(`grok ${n}`)) return `Grok ${n}`;
}

const base = "/api/me/grok";

type Account = {
  id: string;
  label: string;
  email: string | null;
  plan: string | null;
  connected: boolean;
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
  userCode: string | null;
  status:
    | "starting"
    | "authorize"
    | "done"
    | "failed"
    | "cancelled"
    | "expired";
  expiresAt: string;
  error: string | null;
  duplicateOf?: string | null;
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

async function errorOf(response: Response, t: TFunction): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    message?: unknown;
  } | null;
  return typeof body?.message === "string" && body.message
    ? body.message
    : t("Couldn't finish that. Try again.");
}

export function GrokAccounts({
  onAdded,
}: {
  onAdded: (label: string) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [login, setLogin] = useState<Login | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The one sign-in this screen starts on its own, and the name of the account it is for.
  const quick = useRef(false);
  const signingIn = useRef<string | null>(null);

  const listed = useQuery({
    queryKey: ["grok-plan"],
    queryFn: async (): Promise<Listed> => {
      const response = await tryClient(base);
      if (!response.ok) throw new ClientError(response.status, "grok-plan");
      return (await response.json()) as Listed;
    },
    refetchInterval: 5_000,
    retry: false,
  });

  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["grok-plan"] }),
    [queryClient],
  );

  // While a sign-in is open, ask where it stands: the CLI polls xAI and saves the credential alone.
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
            setSaid(
              body.login.duplicateOf
                ? t(
                    "This account was already in the list, so it wasn't duplicated.",
                  )
                : t("Connected."),
            );
            void refresh();
            const name = signingIn.current;
            signingIn.current = null;
            if (name) onAdded(name);
          }
          if (body.login.status === "failed")
            setSaid(
              t(
                "Grok didn't confirm the sign-in. Start again and approve the authorization on the xAI page.",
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
        setSaid(t("This account is already connected."));
        void refresh();
        return;
      }
      setLogin(body.login);
    } catch {
      setSaid(t("Couldn't reach Grok. Try again."));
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

  // Straight into xAI's sign-in, once, as soon as the screen knows the CLI is here.
  const ready = listed.data?.installed === true;
  // biome-ignore lint/correctness/useExhaustiveDependencies: starts once, when the CLI is known to be installed
  useEffect(() => {
    if (!ready || quick.current) return;
    quick.current = true;
    const accounts = listed.data?.accounts ?? [];
    void (async () => {
      const target =
        accounts.find((account) => !account.connected) ??
        (await create(nextGrokName(accounts.map((account) => account.label))));
      if (!target) return;
      signingIn.current = target.label;
      void refresh();
      await connect(target);
    })();
  }, [ready]);

  if (listed.isPending) return <LoadingRows rows={2} />;

  /*
   * A FAILED READ IS NOT "NOT INSTALLED". #253: a route missing from the server answered 404 and
   * this screen said Grok was "not ready" — a runtime state nobody could act on — while the account
   * list was simply unreachable. The error gets its own sentence and a retry; installed=false keeps
   * the sentence below.
   */
  if (listed.isError)
    return (
      <>
        <p className="mb-4 max-w-[46ch] text-base text-muted-foreground">
          {t("Couldn't load Grok accounts. Try again.")}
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
          {t("Grok isn't ready in this Turno yet. Try again in a moment.")}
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

  if (login && login.status !== "done" && login.status !== "failed")
    return (
      <>
        <p className="mb-4 max-w-[46ch] text-base text-muted-foreground">
          {t(
            "Authorize Turno on the xAI page. It shows a short code to type there — there is nothing to paste here.",
          )}
        </p>
        {login.userCode ? (
          <p className="mb-4 font-mono text-2xl tracking-[0.2em]" role="status">
            {login.userCode}
          </p>
        ) : null}
        <Actions>
          {login.url ? (
            <ExternalLink href={login.url}>
              {t("Authorize in Grok")} ↗
            </ExternalLink>
          ) : (
            <span className="text-base text-muted-foreground" role="status">
              {t("Opening Grok…")}
            </span>
          )}
        </Actions>
        <Actions>
          <TextLink onClick={() => void cancel()}>{t("Cancel")}</TextLink>
        </Actions>
      </>
    );

  return (
    <>
      {(data.accounts ?? []).length === 0 ? (
        <p className="mb-4 max-w-[46ch] text-base text-muted-foreground">
          {t("No Grok account yet. Connect your subscription to use it here.")}
        </p>
      ) : (
        <div className="mb-5 overflow-hidden rounded-2xl border border-border bg-card">
          <ul className="m-0 list-none p-0">
            {(data.accounts ?? []).map((account, index) => (
              <GrokAccountRow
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
function GrokAccountRow({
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
  const usage = useQuery({
    queryKey: ["grok-plan-usage", account.id],
    queryFn: async (): Promise<Usage | null> => {
      const response = await tryClient(`/api/me/grok/${account.id}/usage`);
      if (!response.ok) return null;
      return ((await response.json()) as { usage: Usage }).usage;
    },
    enabled: account.connected,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const windows = usage.data?.windows ?? [];
  const menu: AccountMenuItem[] = account.connected
    ? [
        { label: t("Disconnect"), onSelect: onDisconnect },
        {
          label: t("Refresh usage"),
          onSelect: () => void usage.refetch(),
        },
      ]
    : [{ label: t("Connect"), onSelect: onConnect }];
  return (
    <AccountRow
      actions={
        <AccountActions
          busy={busy}
          menu={menu}
          moveDownReason={t(
            "Grok accounts are managed by the Grok CLI and cannot be reordered.",
          )}
          moveUpReason={t(
            "Grok accounts are managed by the Grok CLI and cannot be reordered.",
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
          markId="xai"
          name={t("Grok")}
          reading={account.connected && usage.isPending}
          reason={
            account.connected
              ? usage.data?.unavailableReason
              : t("Connect this account to read its usage.")
          }
          windows={windows}
        />
      }
    />
  );
}

/** The provider this screen belongs to, so the flow knows which path to draw. */
export const GROK_SUBSCRIPTION_PROVIDER = "xai-oauth";
