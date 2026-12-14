import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import type { ModelAccount } from "@/lib/accounts/catalogue";
import { type AccountProvider, brandName } from "@/lib/accounts/catalogue";
import {
  type AddResult,
  addKeyAccount,
  type Scope,
} from "@/lib/accounts/queries";
import {
  Actions,
  ExternalLink,
  Notice,
  PendingDot,
  Primary,
  TextLink,
} from "../first-run/parts";

/** The words for each way adding a key can end badly. Says what to do, not what failed. */
function ErrorNotice({
  result,
  name,
}: {
  result: Exclude<AddResult, { kind: "ok" }>;
  name: string;
}) {
  const { t } = useTranslation();
  const text: Record<typeof result.kind, [string, string]> = {
    bad: [
      t("That key wasn't accepted."),
      t(
        "Check that you copied all of it, with no spaces at the start or end, and paste it again.",
      ),
    ],
    "no-balance": [
      t("The key is right, but the account has no credit."),
      t("{{name}} only lets you use the key once the account has credit.", {
        name,
      }),
    ],
    unavailable: [
      t("This provider isn't available yet."),
      t("Choose another one, or come back later."),
    ],
    offline: [
      t("I couldn't reach {{name}} to test the key.", { name }),
      t("Check your internet connection and try again in a moment."),
    ],
    invalid: [
      t("Check the details."),
      t(
        "The account name can only have letters, numbers, spaces, dots and dashes.",
      ),
    ],
    failed: [
      t("I couldn't test the key."),
      t("Something went wrong on the way. Try again in a moment."),
    ],
  };
  const [title, detail] = text[result.kind];
  return (
    <Notice tone={result.kind === "no-balance" ? "warn" : "bad"}>
      <b className="block font-medium">{title}</b>
      {detail}
    </Notice>
  );
}

/**
 * One key, from the three steps to the verdict. The key goes to the server once, is tested there
 * with the provider before it is kept, and is never shown again: not here, not in a list.
 */
export function KeyForm({
  provider,
  scope,
  onAdded,
  onBack,
  defaultName,
  autoFocus = true,
  replaces,
}: {
  provider: AccountProvider;
  scope: Scope;
  onAdded: (account: ModelAccount) => void;
  onBack: () => void;
  /** The account being reconnected, so the server keeps its row instead of adding one (#197). */
  replaces?: string;
  /**
   * The name this account gets if nobody types one — "Conta 2" beside an existing "Conta 1".
   * Passed in rather than read here: this form is also drawn outside a query provider, and a name
   * is the caller's fact about the list it already has.
   */
  defaultName: string;
  autoFocus?: boolean;
}) {
  const { t } = useTranslation();
  const keyId = useId();
  const nameId = useId();
  const [apiKey, setApiKey] = useState("");
  const [label, setLabel] = useState("");
  const [testing, setTesting] = useState(false);
  const [failure, setFailure] = useState<Exclude<
    AddResult,
    { kind: "ok" }
  > | null>(null);
  const name = brandName(provider, t);

  const submit = async () => {
    setTesting(true);
    setFailure(null);
    const result = await addKeyAccount(scope, {
      provider: provider.keyProvider ?? provider.vendor,
      label: label.trim() || defaultName,
      apiKey: apiKey.trim(),
      ...(replaces ? { replaces } : {}),
    });
    setTesting(false);
    if (result.kind === "ok") {
      setApiKey("");
      onAdded(result.account);
    } else setFailure(result);
  };

  return (
    <>
      <ol className="mb-5 max-w-[46ch] list-none space-y-1 p-0 text-base text-muted-foreground">
        {[
          t("Open the keys page and sign in to your account."),
          t("Create a new key and copy it. It's shown only once."),
          t("Paste it below."),
        ].map((text, index) => (
          <li className="relative py-1.5 pl-[34px]" key={text}>
            <span
              aria-hidden="true"
              className="absolute top-[7px] left-0 grid size-[22px] place-items-center rounded-full bg-(--brand-accent)/12 text-[13px] font-semibold text-(--brand-accent)"
            >
              {index + 1}
            </span>
            {text}
          </li>
        ))}
      </ol>
      {failure ? <ErrorNotice name={name} result={failure} /> : null}
      <label className="mb-3.5 block w-full max-w-[440px]" htmlFor={keyId}>
        <span className="mb-2 block text-[14.5px] text-muted-foreground">
          {t("Key")}
        </span>
        <Input
          aria-invalid={failure?.kind === "bad" || undefined}
          autoComplete="off"
          autoFocus={autoFocus}
          className="h-[54px] rounded-[14px] px-[18px] font-mono text-base md:text-base"
          disabled={testing}
          id={keyId}
          onChange={(event) => {
            setApiKey(event.target.value);
            if (failure) setFailure(null);
          }}
          placeholder={t("Paste it here")}
          spellCheck={false}
          type="password"
          value={apiKey}
        />
      </label>
      <label className="mb-[22px] block w-full max-w-[440px]" htmlFor={nameId}>
        <span className="mb-2 block text-[14.5px] text-muted-foreground">
          {t("Account name (optional)")}
        </span>
        <Input
          autoComplete="off"
          className="h-[54px] rounded-[14px] px-[18px] text-base md:text-base"
          disabled={testing}
          id={nameId}
          maxLength={80}
          onChange={(event) => setLabel(event.target.value)}
          placeholder={t("Account name")}
          value={label}
        />
      </label>
      <Actions className="lg:[&>a]:order-first">
        {provider.keyUrl ? (
          <ExternalLink href={provider.keyUrl} tone="secondary">
            {t("Open the keys page")} ↗
          </ExternalLink>
        ) : null}
        <Primary disabled={!apiKey.trim() || testing} onClick={submit}>
          {testing ? (
            <>
              <PendingDot className="bg-current" />
              {t("Testing the key…")}
            </>
          ) : failure ? (
            t("Test again")
          ) : (
            t("Test and connect")
          )}
        </Primary>
        <TextLink onClick={onBack}>{t("Change provider")}</TextLink>
      </Actions>
    </>
  );
}
