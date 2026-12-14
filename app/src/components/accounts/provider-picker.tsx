import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/marks/brand-mark";
import { Switch } from "@/components/ui/switch";
import {
  type AccountProvider,
  brandName,
  canKey,
  canSubscribe,
  featured,
  GROUP_ORDER,
  type GroupId,
  groupOf,
  markIdOf,
  orderedProviders,
  pickable,
  providerName,
  regionalCount,
} from "@/lib/accounts/catalogue";
import { cn } from "@/lib/utils";
import { ChoiceList, ChoiceRow, TextLink } from "../first-run/parts";

/** A neutral tile for a provider whose owner publishes no mark: its name stays beside it. */
function Tile({ provider, size }: { provider: AccountProvider; size: string }) {
  const mark = markIdOf(provider.vendor);
  return mark ? (
    <BrandMark className={size} id={mark} name={provider.label} />
  ) : (
    <span
      aria-hidden="true"
      className={cn("rounded-md border border-border bg-muted", size)}
    />
  );
}

export { Tile as ProviderTile };

/**
 * How a provider can be connected, said on the row before it is opened: a plan, a key, or both.
 * Only what the server answers for — a provider it does not offer a plan for never shows "Assinatura".
 */
function SignInBadges({ provider }: { provider: AccountProvider }) {
  const { t } = useTranslation();
  const plan = canSubscribe(provider);
  const key = canKey(provider);
  if (!plan && !key) return null;
  return (
    <span className="flex items-center gap-1.5">
      {plan ? (
        <span className="rounded-full bg-(--brand-accent)/12 px-2 py-0.5 text-xs font-medium text-foreground">
          {t("Plan")}
        </span>
      ) : null}
      {key ? (
        <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
          {t("Key")}
        </span>
      ) : null}
    </span>
  );
}

/**
 * Which provider is it? The featured six first; "All providers" opens the whole list with a search,
 * a chip per group and the switch for the regional ones. What cannot be tested is not here at all.
 */
export function ProviderPicker({
  providers,
  onPick,
  onSkip,
  skipLabel,
  rowSize = "size-[26px]",
}: {
  providers: AccountProvider[];
  onPick: (provider: AccountProvider) => void;
  /** The way out under the list, e.g. "Continue with the company's AI". */
  onSkip?: () => void;
  skipLabel?: string;
  rowSize?: string;
}) {
  const { t } = useTranslation();
  const regionalId = useId();
  const [all, setAll] = useState(false);
  const [regional, setRegional] = useState(false);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<GroupId | "all">("all");

  const total = pickable(providers, { regional: false }).length;
  const regionals = regionalCount(providers);
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return orderedProviders(
      pickable(providers, { regional })
        .filter(
          (provider) => group === "all" || groupOf(provider.vendor) === group,
        )
        .filter(
          (provider) =>
            !needle ||
            provider.vendor.toLowerCase().includes(needle) ||
            providerName(provider, t).toLowerCase().includes(needle),
        ),
      (provider) => providerName(provider, t),
    );
  }, [providers, regional, query, group, t]);
  const countLabel = (count: number) =>
    count === 1 ? t("1 provider") : t("{{count}} providers", { count });

  const groupName = (id: GroupId) =>
    ({
      main: t("Main ones"),
      labs: t("Labs"),
      gateways: t("Gateways and hosting"),
      code: t("For coding"),
    })[id];

  if (!all) {
    return (
      <>
        <ChoiceList>
          {featured(providers).map((provider) => (
            <ChoiceRow
              badge={<SignInBadges provider={provider} />}
              icon={<Tile provider={provider} size={rowSize} />}
              key={provider.vendor}
              onClick={() => onPick(provider)}
              title={brandName(provider, t)}
            />
          ))}
        </ChoiceList>
        <div className="flex flex-col items-start gap-0.5">
          <TextLink onClick={() => setAll(true)}>
            {t("See all providers ({{count}})", { count: total })}
          </TextLink>
          {onSkip ? <TextLink onClick={onSkip}>{skipLabel}</TextLink> : null}
        </div>
      </>
    );
  }

  return (
    <div className="flex min-h-0 w-full max-w-[480px] flex-col">
      <input
        aria-label={t("Search provider")}
        className="mb-3 h-11 w-full rounded-xl border border-input bg-transparent px-3.5 text-base transition-[color,border-color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/15 dark:focus-visible:border-white/45 dark:focus-visible:ring-white/10"
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t("Search provider")}
        type="search"
        value={query}
      />
      <fieldset
        aria-label={t("Groups")}
        className="m-0 mb-3 flex min-w-0 flex-wrap gap-2 border-0 p-0"
      >
        {(["all", ...GROUP_ORDER] as const).map((id) => (
          <button
            aria-pressed={group === id}
            className={cn(
              "rounded-full border px-3.5 py-1.5 text-sm transition-colors",
              group === id
                ? "border-(--brand-accent) bg-(--brand-accent)/12 text-foreground"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
            key={id}
            onClick={() => setGroup(id)}
            type="button"
          >
            {id === "all" ? t("All") : groupName(id)}
          </button>
        ))}
      </fieldset>
      <div
        className="max-h-[60dvh] min-h-0 overflow-y-auto border-t border-border max-md:max-h-[44dvh] [&>button]:min-h-[58px] [&>button]:py-2"
        data-testid="all-providers"
      >
        {shown.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">
            {t("No provider matches that search.")}
          </p>
        ) : (
          <>
            <p
              className="px-1 py-3 text-xs font-medium text-muted-foreground"
              role="status"
            >
              {countLabel(shown.length)}
            </p>
            {group === "all" ? (
              shown.map((provider) => (
                <ChoiceRow
                  badge={<SignInBadges provider={provider} />}
                  icon={<Tile provider={provider} size="size-6" />}
                  key={provider.vendor}
                  onClick={() => onPick(provider)}
                  title={providerName(provider, t)}
                />
              ))
            ) : (
              <section>
                <h3 className="px-1 pt-1 pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  {groupName(group)}
                </h3>
                {shown.map((provider) => (
                  <ChoiceRow
                    badge={<SignInBadges provider={provider} />}
                    icon={<Tile provider={provider} size="size-6" />}
                    key={provider.vendor}
                    onClick={() => onPick(provider)}
                    title={providerName(provider, t)}
                  />
                ))}
              </section>
            )}
          </>
        )}
      </div>
      {regionals > 0 ? (
        <div className="mt-4 flex items-center gap-3 text-[15px] text-muted-foreground">
          <Switch
            checked={regional}
            id={regionalId}
            onCheckedChange={setRegional}
          />
          <label htmlFor={regionalId}>
            {t("Show providers from China ({{count}})", { count: regionals })}
          </label>
        </div>
      ) : null}
      <div className="mt-2">
        <TextLink onClick={() => setAll(false)}>{t("Back")}</TextLink>
      </div>
    </div>
  );
}
