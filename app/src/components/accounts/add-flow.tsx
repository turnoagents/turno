import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  type AccountProvider,
  accountsOfProvider,
  brandName,
  canKey,
  canSubscribe,
  nextAccountLabel,
} from "@/lib/accounts/catalogue";
import { accountsQueryOptions, type Scope } from "@/lib/accounts/queries";
import { Actions, TextLink } from "../first-run/parts";
import { ClaudeCodeAccounts } from "./claude-code-accounts";
import { GeminiPlanAccounts } from "./gemini-plan-accounts";
import { GrokAccounts } from "./grok-accounts";
import { KeyForm } from "./key-form";
import { ProviderTile } from "./provider-picker";
import { SubscriptionFlow } from "./subscription-flow";

/**
 * What happens after a provider is picked: how to sign in (where there's a choice), then the key
 * or the plan. One piece for first-run and for Settings, so the two never drift. `heading` draws
 * the title in the size of the place it's in.
 */
export function AddFlow({
  provider,
  scope,
  heading,
  onAdded,
  onBack,
  initialMode,
  reconnectAccountId,
}: {
  provider: AccountProvider;
  scope: Scope;
  heading: (text: string) => React.ReactNode;
  /** `label` is what the new account is called: its e-mail, or the name it was given. */
  onAdded: (label: string) => void;
  onBack: () => void;
  /** The account being reconnected, if any; the key form sends it as `replaces` (#197). */
  reconnectAccountId?: string | null;
  /**
   * The step to open on, for a reconnect (#197): a key account goes straight to the key, a plan
   * account to its sign-in. Absent keeps the usual choice (or the only path the provider has).
   */
  initialMode?: "key" | "plan";
}) {
  const { t } = useTranslation();
  const name = brandName(provider, t);
  /*
   * THE DEFAULT NAME FOR THE NEXT ACCOUNT, decided here because this is the one piece that always
   * sits under the query provider that holds the account list. "Conta 2" beside an existing "Conta
   * 1": every account used to arrive as "Main account", so two of them read the same.
   */
  const accounts = useQuery(accountsQueryOptions(scope));
  const pool = provider.keyProvider ?? provider.vendor;
  const defaultName = nextAccountLabel(
    t,
    accountsOfProvider(accounts.data?.accounts ?? [], pool).length,
  );
  const plan = canSubscribe(provider);
  const key = canKey(provider);
  const both = plan && key;
  /** Which provider the plan path belongs to: the Claude Plan has its own screen now. */
  const target = provider.subscriptionProvider ?? provider.vendor;
  const [mode, setMode] = useState<"method" | "key" | "plan">(
    initialMode === "key" && key
      ? "key"
      : initialMode === "plan" && plan
        ? "plan"
        : both
          ? "method"
          : plan
            ? "plan"
            : "key",
  );
  const toMethod = () => setMode("method");
  /*
   * WHICH ACCOUNT IS BEING RECONNECTED (#467). With three accounts on screen the dialog said only
   * "Claude", so somebody who had two rows needing a login could not tell which one they had pressed
   * — and signing in with the wrong e-mail would fix nothing.
   */
  const reconnecting = reconnectAccountId
    ? (accounts.data?.accounts ?? []).find(
        (candidate) => candidate.id === reconnectAccountId,
      )
    : undefined;
  const reconnectingAs =
    reconnecting?.accountIdentifier ?? reconnecting?.label ?? null;
  const head = (
    <div className="mb-3.5 flex items-center gap-3.5">
      <ProviderTile provider={provider} size="size-7" />
      <span className="text-[15px] text-muted-foreground">{name}</span>
      {reconnectingAs ? (
        <>
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
          <span className="min-w-0 truncate text-[15px] text-foreground">
            {reconnectingAs}
          </span>
        </>
      ) : null}
    </div>
  );

  if (mode === "method")
    return (
      <>
        {head}
        {heading(t("How do you want to sign in?"))}
        <p className="mb-5 max-w-[46ch] text-base text-muted-foreground">
          {t(
            "The plan uses your {{name}} subscription. A key uses the provider's API, which charges by use.",
            { name },
          )}
        </p>
        <Actions className="lg:flex-col lg:items-start lg:[&>button:not([data-link])]:w-[420px]">
          <Button
            className="h-[58px] w-full justify-between rounded-[14px] px-6 text-[17px]"
            onClick={() => setMode("plan")}
            type="button"
          >
            {t("Sign in with the plan")}
            <span aria-hidden="true">›</span>
          </Button>
          <Button
            className="h-[52px] w-full justify-between rounded-[14px] px-6 text-base"
            onClick={() => setMode("key")}
            type="button"
            variant="outline"
          >
            {t("Use a key")}
            <span aria-hidden="true">›</span>
          </Button>
          <TextLink onClick={onBack}>{t("Back")}</TextLink>
        </Actions>
      </>
    );

  if (mode === "plan")
    return (
      <>
        {head}
        {heading(t("Sign in to {{name}}.", { name }))}
        {target === "anthropic" ? (
          <ClaudeCodeAccounts
            accountId={reconnectAccountId}
            onAdded={(label) => {
              onAdded(label);
            }}
          />
        ) : target === "xai-oauth" ? (
          /* The xAI Plan has its own screen: a device sign-in, and one weekly ring. */
          <GrokAccounts
            onAdded={(label) => {
              onAdded(label);
            }}
          />
        ) : target === "antigravity-plan" ? (
          /*
           * The Google Plan has its own screen too: the official Google program opens Google's
           * own page and finishes the sign-in by itself, with no code to paste.
           */
          <GeminiPlanAccounts
            accountId={reconnectAccountId}
            onAdded={(label) => {
              onAdded(label);
            }}
          />
        ) : (
          <SubscriptionFlow
            defaultName={defaultName}
            onAdded={onAdded}
            onBack={() => (both ? toMethod() : onBack())}
            provider={provider}
            scope={scope}
          />
        )}
      </>
    );

  return (
    <>
      {head}
      {heading(t("Get a key at {{name}}.", { name }))}
      <KeyForm
        defaultName={defaultName}
        onAdded={(account) => onAdded(account.label)}
        onBack={both ? toMethod : onBack}
        provider={provider}
        replaces={reconnectAccountId ?? undefined}
        scope={scope}
      />
    </>
  );
}
