import {
  IconCheck,
  IconChevronDown,
  IconPlus,
  IconSearch,
} from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { HarnessMark } from "@/components/agents/harness-mark";
import { ChooseModelButton } from "@/components/models/choose-model";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import i18n from "@/i18n";
import { accountMarkId } from "@/lib/accounts/catalogue";
import { markFor } from "@/lib/marks";
import {
  accountNumber,
  groupModelsByVendor,
  type ModelAccountGroup,
  modelAccounts,
  splitOlder,
} from "@/lib/models/accounts";
import { effortLabel, type ModelPick, switchModel } from "@/lib/models/effort";
import type { ModelCatalogue, ModelOption } from "@/lib/models/queries";
import { cn } from "@/lib/utils";

const DEFAULT_EFFORT = "__default__";
/** The speed row's "let the model decide", which is what an absent speed means. */
const DEFAULT_SPEED = "__default__";

/**
 * HOW A SERVICE TIER READS. `standard` is the ordinary speed, `fast`/`priority` the faster one the
 * provider sells; the catalogue's names are the protocol's, and a person reads a word, not a flag.
 */
const SPEED_LABELS: Record<string, string> = {
  standard: "Standard",
  fast: "Fast",
  priority: "Priority",
  flex: "Flex",
  pro: "Pro",
  ultrafast: "Ultra fast",
};

function speedLabel(speed: string): string {
  return i18n.t(
    SPEED_LABELS[speed] ?? speed.charAt(0).toUpperCase() + speed.slice(1),
  );
}

/*
 * THE POPUP'S MEASURES, from the design system's "Padrões do app" (20/11): a row of 32 with a
 * radius of 8, a maker's title in the micro caption, and the menu shadow (0 4 16 / 10% over
 * 0 1 3 / 6%). Taken from the tokens when #335 lands.
 */
const ROW =
  "flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none";
const GROUP_TITLE =
  "flex items-center gap-1.5 font-medium text-muted-foreground text-xs tracking-[0.02em]";
const MENU_SHADOW =
  "shadow-[0_4px_16px_rgb(0_0_0/0.1),0_1px_3px_rgb(0_0_0/0.06)]";

/**
 * WHO MAKES A MODEL, as the label beside its name. The catalogue's `source` names the listing, which
 * is the installation's even when the plan serves the row, so the row's own vendor is what says the
 * provider a person recognises.
 */
const VENDOR_LABEL: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Claude",
  google: "Google",
  xai: "xAI",
  deepseek: "DeepSeek",
  mistral: "Mistral",
  meta: "Meta",
  qwen: "Qwen",
  // The makers the catalogue lists beyond the first group (#372): a monogram takes the first letter
  // of this name, so it is spelled the way the maker is.
  minimax: "MiniMax",
  kimi: "Kimi",
  moonshot: "Moonshot",
  zai: "Z.AI",
  nous: "Nous",
  nvidia: "NVIDIA",
  cohere: "Cohere",
  perplexity: "Perplexity",
  groq: "Groq",
  cerebras: "Cerebras",
  together: "Together AI",
  ai21: "AI21 Labs",
  inception: "Inception",
  baidu: "Baidu",
  bytedance: "ByteDance",
  stepfun: "StepFun",
  xiaomimimo: "Xiaomi MiMo",
  openrouter: "OpenRouter",
};

function vendorName(id: string | null | undefined): string | null {
  return id ? (VENDOR_LABEL[id] ?? null) : null;
}

/**
 * A maker's mark in the picker (#372). Where the maker has one vendored, that is drawn; where it has
 * none, a neutral circle with the maker's first letter stands in, so the list never holds an empty box.
 * The name beside the row still says who makes the model, and the letter is nobody's logo.
 */
function VendorMark({
  id,
  name,
  size,
}: {
  id: string | null;
  name: string;
  size: "row" | "account";
}) {
  if (id && markFor(id))
    return (
      <HarnessMark
        className={size === "row" ? "size-4" : "size-6"}
        id={id}
        name={name}
      />
    );
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 place-items-center rounded-full bg-muted font-semibold text-muted-foreground leading-none",
        size === "row" ? "size-4 text-[10px]" : "size-6 text-xs",
      )}
      data-testid="vendor-monogram"
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

/**
 * THE CHOICE MARK OF A ROW (#370): a filled circle with a check on the one chosen, an empty circle on
 * every other row, at the left of the row, in the model list and the effort column alike.
 */
function RadioMark({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-4 shrink-0 place-items-center rounded-full border",
        checked
          ? "border-primary bg-primary text-primary-foreground"
          : "border-muted-foreground/50",
      )}
      data-checked={checked}
    >
      {checked ? <IconCheck className="size-2.5" /> : null}
    </span>
  );
}

/**
 * The conversation's model, opened from the chip at the top of the chat (`SCRUM` 15/11, #104).
 *
 * THE POPUP IS TWO SPACES. A column of the connected accounts down the left — one mark each, a
 * number when two accounts share a provider, and a "+" that goes to Settings › My AI accounts —
 * and, to its right, the account chosen: its name, who signed in, a search, its models, and the
 * effort and speed the model runs at. Picking a model of another account switches the account this
 * conversation uses, because the account IS the credential the next run spends.
 *
 * WHO MAY SERVE WHAT IS THE SERVER'S ANSWER. The catalogue arrives already narrowed per account
 * (`catalogue-for-actor.ts`, #90); this screen groups and draws what it was given and never decides
 * which account is allowed what.
 *
 * NARROW SCREENS PUT THE ACCOUNTS IN A ROW ON TOP: a column of marks beside a list leaves neither
 * enough width on a phone, so the same marks become a horizontal strip and everything else keeps its
 * place.
 */
export function ConversationModelMenu({
  catalogue,
  value,
  onChange,
  disabled,
  onAddAccount,
  canEditAgent,
}: {
  catalogue: ModelCatalogue | undefined;
  value: ModelPick | undefined;
  onChange: (pick: ModelPick) => void;
  disabled?: boolean;
  /** Where the "+" goes: Settings › My AI accounts › Add an account. */
  onAddAccount?: () => void;
  /**
   * Whether this person may change the Bot's own model (#458). The picker's sentence has to say
   * what the pick will actually do: the Bot's model for everybody, or this conversation's alone.
   */
  canEditAgent?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [olderOpen, setOlderOpen] = useState(false);
  /** The account whose models are shown, chosen when the popup opens from the model in use. */
  const [chosenAccount, setChosenAccount] = useState<string | null | undefined>(
    undefined,
  );

  const selected = useMemo(() => {
    if (!catalogue || !value) return undefined;
    const sameId = catalogue.models.filter((model) => model.id === value.model);
    /*
     * TWO ACCOUNTS, ONE MODEL ID (`SCRUM` 15/11, #104). The pick names the account it was listed
     * under; taking the first row with that id would show the other account's credential, and the
     * conversation would appear to run on an account the person never chose.
     */
    return (
      (value.accountId
        ? sameId.find((model) => model.account?.id === value.accountId)
        : undefined) ??
      sameId[0] ??
      catalogue.models.find((model) => model.id === catalogue.default)
    );
  }, [catalogue, value]);

  const accounts = useMemo(
    () => (catalogue ? modelAccounts(catalogue) : []),
    [catalogue],
  );
  const defaultModel = useMemo(
    () => catalogue?.models.find((model) => model.id === catalogue.default),
    [catalogue],
  );

  if (!catalogue) return null;
  /*
   * NO MODEL TO NAME. `catalogue.default` is the installation's configured model even when nothing
   * can reach it; the conversation would show "GPT-6 Astra" over an agent that cannot answer. The
   * chip becomes the way to connect one instead.
   */
  if (catalogue.usable === false)
    return (
      <ChooseModelButton
        className="max-w-56 md:max-w-72 lg:max-w-96"
        onConnect={onAddAccount}
      />
    );
  if (!value || !selected) return null;

  /*
   * WHICH ACCOUNT IS SHOWN. An explicit pick in the column wins; otherwise the one the model in use
   * belongs to, so opening the popup lands where the conversation already is.
   */
  const activeAccount: ModelAccountGroup | undefined =
    chosenAccount === undefined
      ? (accounts.find(
          (group) => group.id === (selected.account?.id ?? null),
        ) ?? accounts[0])
      : (accounts.find((group) => group.id === chosenAccount) ?? accounts[0]);
  const accountModels = activeAccount?.models ?? catalogue.models;

  const matches = (model: ModelOption) => {
    const needle = query.trim().toLowerCase();
    return (
      !needle ||
      model.label.toLowerCase().includes(needle) ||
      model.id.toLowerCase().includes(needle)
    );
  };
  const filtered = accountModels.filter(matches);
  const { current, older } = splitOlder(filtered);
  const shown = query.trim()
    ? filtered
    : olderOpen
      ? [...current, ...older]
      : current;

  /*
   * THE LIST BY PROVIDER (#317): the models of one maker sit together under its name, the one the
   * conversation runs on first. With a single maker the account's own heading already says it, so
   * the group titles appear only when there are two or more.
   */
  const groups = groupModelsByVendor(shown, {
    currentVendor: selected.vendor ?? selected.provider ?? null,
    fallbackVendor: activeAccount?.vendor ?? null,
  });

  /*
   * "NEW" ONLY WHERE IT TELLS TWO ROWS APART, IN THE LIST AS IT IS DRAWN (`SCRUM` 15/11, #104). The
   * server keeps the tag off a catalogue that is all new; this is the same rule for what is on screen:
   * with the older models folded away, three new rows beside each other say nothing, and the tag
   * returns when the list shows a new model next to one that is not (older opened, or a search).
   */
  const newDistinguishes =
    shown.some((model) => model.isNew) && shown.some((model) => !model.isNew);

  const choose = (model: ModelOption) => {
    onChange(switchModel({ model: selected.id, effort: value.effort }, model));
    setQuery("");
    /*
     * A MODEL WITH EFFORT LEVELS KEEPS THE MENU OPEN (CEO, 13/12: "ao clicar em outro provedor, não
     * aparece a opção de effort"). The column belongs to the model in use, so closing on the pick
     * hid it exactly when the person had just chosen a model on another account. Now the pick
     * lands, the column appears beside it, and a click outside or Esc closes as before.
     */
    if (!model.efforts?.length) setOpen(false);
  };

  const effort = selected.efforts?.length
    ? (value.effort ?? selected.defaultEffort ?? DEFAULT_EFFORT)
    : undefined;
  /*
   * SPEED IS NOT DRAWN YET (CEO 15/11, #130). The catalogue already carries the faster tiers a
   * provider sells, and this menu can show them, but the choice is not saved or passed to the
   * provider yet — a control that changes nothing is worse than no control. Flip this to true when
   * the server keeps the speed with the conversation and sends it on.
   */
  const speedSettled = false;
  const speeds = speedSettled ? (selected.speeds ?? []) : [];
  const accountLabel = activeAccount?.label || selected.account?.label || null;
  /*
   * THE CHIP NAMES THE PAIR THAT WILL RUN, NOT THE COLUMN BEING BROWSED (#544).
   *
   * Clicking another account's tab changes which models are listed; it does not change the
   * conversation's model. The chip took its account from `activeAccount`, so browsing the ChatGPT
   * plan while the saved model was a CommandCode one read "DeepSeek V4.1 Flash · ChatGPT" — a pair
   * that account cannot serve. The saved model's own account is the fact; the popover's heading
   * keeps the browsed one, because there the column is what the person is looking at.
   */
  const savedAccount =
    accounts.find(
      (group) => group.id === (value.accountId ?? selected.account?.id ?? null),
    ) ?? null;
  const savedAccountLabel =
    savedAccount?.label || selected.account?.label || null;
  const accountVia =
    activeAccount?.via === "key"
      ? t("Your key")
      : activeAccount?.via === "subscription"
        ? t("Your subscription")
        : activeAccount
          ? t("Company AI")
          : null;
  /*
   * THE HEADING NEVER SAYS THE SAME THING TWICE (#393): the second line is there only for what the
   * first does not hold, who signed in or how it is paid for. "Meu CommandCode / Meu CommandCode"
   * was the repetition the CEO saw.
   */
  const accountTitle = vendorName(activeAccount?.vendor) ?? accountLabel ?? "";
  // How it is paid for rides in the tooltip only (the CEO's drawing, #104), never as a line of its own.
  const accountDetail =
    vendorName(activeAccount?.vendor) &&
    accountLabel &&
    accountLabel !== accountTitle
      ? accountLabel
      : null;
  const effortText = selected.efforts?.length
    ? effortLabel(
        effort === DEFAULT_EFFORT || !effort
          ? (selected.defaultEffort ?? "default")
          : effort,
      )
    : null;

  /*
   * THE EFFORT COLUMN (design system, 20/11; titled "Esforço", #370): rows of 32, only the efforts
   * this model takes, "Padrão" beside the one the provider uses and a filled radio on the one running
   * (an empty radio on the others, #370). A model
   * that takes none has no column, and the popup is one account panel wide.
   */
  /*
   * AN EFFORT COLUMN BELONGS TO THE MODEL IN USE, AND ONLY WHEN THIS ACCOUNT SERVES IT (#544).
   * Clicking an account whose listing failed used to leave the previous account's effort column
   * beside an empty panel, as if the model ran there.
   */
  const selectedInAccount = accountModels.some(
    (model) => model.id === selected.id,
  );
  const effortRows =
    effort !== undefined && selectedInAccount
      ? [
          ...(selected.efforts ?? []).map((level) => ({
            key: level,
            value: level,
            label: effortLabel(level),
            isDefault: level === selected.defaultEffort,
          })),
          ...(!selected.defaultEffort
            ? [
                {
                  key: DEFAULT_EFFORT,
                  value: DEFAULT_EFFORT,
                  label: t("Default"),
                  isDefault: false,
                },
              ]
            : []),
        ]
      : [];
  const effortList =
    effortRows.length > 0 ? (
      <div
        className="flex min-h-0 flex-col p-1.5 max-sm:border-t sm:w-[10.5rem] sm:shrink-0 sm:border-l"
        data-slot="model-effort"
      >
        <p aria-hidden className={cn(GROUP_TITLE, "px-2 pt-1.5 pb-1")}>
          {t("Effort")}
        </p>
        <div aria-label={t("Effort")} className="flex flex-col" role="listbox">
          {effortRows.map((row) => {
            const current = row.value === effort;
            return (
              <button
                aria-selected={current}
                className={ROW}
                key={row.key}
                onClick={() =>
                  onChange({
                    model: selected.id,
                    effort: row.value === DEFAULT_EFFORT ? null : row.value,
                  })
                }
                role="option"
                type="button"
              >
                <RadioMark checked={current} />
                <span className="min-w-0 flex-1 truncate text-left">
                  {row.label}
                </span>
                {row.isDefault ? (
                  <span className="shrink-0 text-muted-foreground text-xs">
                    {t("Default")}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    ) : null;

  return (
    // The full name on hover and on keyboard focus (#372). Off while the menu is open.
    <Tooltip disabled={open}>
      <TooltipTrigger render={<span className="inline-flex min-w-0 shrink" />}>
        <Popover
          onOpenChange={(next) => {
            setOpen(next);
            // Every open starts where the conversation is, not on the last account browsed.
            if (!next) setChosenAccount(undefined);
          }}
          open={open}
        >
          <PopoverTrigger
            render={
              <Button
                aria-label={t("AI model: {{model}}", { model: selected.label })}
                className="h-8 min-w-0 max-w-56 shrink gap-1.5 px-2 font-normal text-muted-foreground max-sm:max-w-64 md:max-w-72 lg:max-w-96"
                data-slot="conversation-model"
                /*
                 * A SAVE DOES NOT TAKE THE PICKER AWAY (#394). The pick is already on screen
                 * (optimistic) and a refusal undoes it with a toast, so disabling the control only
                 * added the save's latency to the click that started it. `disabled` still keeps it
                 * closed when the conversation cannot run, and `choosable` when there is nothing to
                 * choose.
                 */
                disabled={disabled || !catalogue.choosable}
                size="sm"
                type="button"
                variant="ghost"
              >
                {/*
                 * THE NAME MAY SHRINK TOO (#151). It used to be `shrink-0`, so on a phone it kept its
                 * full width and spilled out of the button — over the status badge — instead of ending
                 * in an ellipsis. The mark is `shrink-0`: a model with no mark reads as nothing.
                 */}
                <span className="min-w-0 max-w-44 shrink truncate text-foreground">
                  {selected.label}
                </span>
                {/*
                 * THE COMPLEMENT IS WHAT GIVES WAY FIRST (#151). On a phone it leaves entirely, which
                 * is cleaner than a bullet and an ellipsis: the model's own name keeps the room, the
                 * status badge never wraps, and the conversation's name stays readable.
                 */}
                {/*
                 * ON A PHONE THE COMPLEMENT STAYS (#606): the model name gives way first, but the
                 * effort and the account are the two choices a person checks before sending, so
                 * they keep their room and truncate only themselves on a very long account label.
                 */}
                {effortText ? (
                  <span className="min-w-0 max-w-20 shrink-0 truncate text-xs text-muted-foreground">
                    · {effortText}
                  </span>
                ) : null}
                {savedAccountLabel ? (
                  <span className="min-w-0 max-w-24 shrink-0 truncate text-xs text-muted-foreground">
                    · {savedAccountLabel}
                  </span>
                ) : null}
                <IconChevronDown
                  aria-hidden
                  className="hidden size-3.5 shrink-0 sm:block"
                />
              </Button>
            }
          />
          <PopoverContent
            align="start"
            className={cn(
              // Radius 12, a hairline and the menu shadow, not the ring the other popovers wear.
              "gap-0 overflow-hidden rounded-xl border border-border p-0 ring-0",
              MENU_SHADOW,
              // 34rem, not 30: the list column is then 320, which holds the longest CommandCode
              // name ("DeepSeek V4 Flash Vision Exp") beside its "New" tag without a cut (#393).
              effortList
                ? "w-[min(34rem,calc(100vw-2rem))]"
                : "w-[min(19.5rem,calc(100vw-2rem))]",
              "max-sm:w-[calc(100vw-1rem)]",
            )}
            side="top"
            sideOffset={8}
          >
            <PopoverTitle className="sr-only">{t("AI model")}</PopoverTitle>
            {/*
             * THE ACCOUNTS, THE ACCOUNT'S MODELS AND THE EFFORTS, side by side on a wide screen and
             * stacked on a phone. On a phone the account strip is one row of marks and the account's
             * own panel takes the room under it; without an explicit column direction the strip's
             * `flex` grew to fill the popup and left the panel with nothing (`SCRUM` 15/11, #104).
             * 56 + 256 + 168 is the design system's 480.
             */}
            <div className="flex min-h-0 flex-row max-sm:flex-col">
              {/*
               * THE ACCOUNTS. A column on a wide screen, a row on a narrow one; each mark is the
               * vendor's own, numbered when one provider has more than one account.
               */}
              <div
                aria-label={t("Accounts")}
                className="flex shrink-0 gap-1 overflow-x-auto border-r p-1.5 max-sm:w-full max-sm:flex-none max-sm:flex-row max-sm:border-r-0 max-sm:border-b sm:w-14 sm:flex-col sm:items-center sm:overflow-visible"
                role="tablist"
              >
                {accounts.map((group, index) => {
                  const number = accountNumber(accounts, index);
                  const active = group.id === activeAccount?.id;
                  return (
                    <button
                      aria-label={group.label || t("Company AI")}
                      aria-selected={active}
                      className={
                        active
                          ? "relative grid size-10 shrink-0 place-items-center rounded-lg bg-muted"
                          : "relative grid size-10 shrink-0 place-items-center rounded-lg hover:bg-muted/60"
                      }
                      key={group.id ?? "installation"}
                      onClick={() => {
                        setChosenAccount(group.id);
                        setQuery("");
                        setOlderOpen(false);
                      }}
                      role="tab"
                      title={group.label}
                      type="button"
                    >
                      <VendorMark
                        id={accountMarkId(group.vendor) ?? group.vendor}
                        name={vendorName(group.vendor) ?? group.label}
                        size="account"
                      />
                      {number !== undefined ? (
                        <span className="absolute right-0.5 bottom-0.5 rounded-full bg-background px-1 text-[11px] tabular-nums">
                          {number}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
                {onAddAccount ? (
                  <button
                    aria-label={t("Add an account")}
                    className="grid size-10 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted/60"
                    onClick={onAddAccount}
                    type="button"
                  >
                    <IconPlus aria-hidden className="size-4" />
                  </button>
                ) : null}
              </div>

              {/*
               * THE ACCOUNT CHOSEN: its product, who signed in, the search, and its models.
               */}
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <div className="border-b px-3 py-2.5">
                  <p
                    className="truncate font-medium text-sm"
                    title={accountTitle}
                  >
                    {accountTitle}
                  </p>
                  {/*
                   * THE WHOLE ADDRESS UNDER THE NAME. The line above is cut to the width of the
                   * popup; this one is where a long address can be read in full. How it is paid for
                   * rides in the tooltip: the CEO's drawing (#104) gives the address this line alone,
                   * and "Sua chave" beside it read as part of the address.
                   */}
                  {accountDetail ? (
                    <p
                      className="truncate text-muted-foreground text-xs"
                      title={[accountDetail, accountVia]
                        .filter(Boolean)
                        .join(" · ")}
                    >
                      {accountDetail}
                    </p>
                  ) : null}
                  {/*
                    WHAT THIS PICK WILL DO (#458). A Claude plan always runs the whole Bot, and a
                    person who may edit the Bot gets the same reach on any provider; anybody else
                    changes only this conversation, and the sentence says so instead of promising a
                    change the server would refuse.
                  */}
                  {accountModels.some(
                    (model) => model.provider === "claude-code",
                  ) || canEditAgent ? (
                    <p className="text-muted-foreground text-xs">
                      {t("Picking one changes the model of this agent.")}
                    </p>
                  ) : (
                    <p className="text-muted-foreground text-xs">
                      {t("Picking one changes the model of this conversation.")}
                    </p>
                  )}
                </div>
                {/* The search is a row of 40 with a hairline under it, not a boxed field. */}
                <label className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
                  <IconSearch
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                  <input
                    aria-label={t("Search models")}
                    // The popup opens on its search, so a name can be typed straight away (as it always did).
                    // biome-ignore lint/a11y/noAutofocus: a popup the person just opened, whose first act is to search.
                    autoFocus
                    className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t("Search models")}
                    value={query}
                  />
                </label>
                <div className="max-h-64 overflow-y-auto p-1.5" role="listbox">
                  {shown.length === 0 ? (
                    <p className="px-2 py-3 text-muted-foreground text-sm">
                      {/*
                        AN ACCOUNT WITH NO MODELS READ (#544) is not an empty list: the account is
                        connected and only its listing failed, so the sentence says which it is and
                        what to do, instead of "no models match" as if the account did not exist.
                      */}
                      {activeAccount?.needsReconnect
                        ? t("This account needs to be connected again.")
                        : activeAccount?.modelsListed === false
                          ? t(
                              "This account's models couldn't be read. Try again in a moment.",
                            )
                          : t("No models match.")}
                    </p>
                  ) : (
                    groups.map((group) => (
                      // biome-ignore lint/a11y/useSemanticElements: a listbox groups its options with role="group"; a fieldset has no place in one.
                      <div
                        aria-label={
                          group.title ??
                          vendorName(group.vendor) ??
                          t("Other models")
                        }
                        data-testid="model-group"
                        key={group.title ?? group.vendor ?? "none"}
                        role="group"
                      >
                        {groups.length > 1 ? (
                          <p
                            aria-hidden
                            className={cn(GROUP_TITLE, "px-2 pt-2 pb-1")}
                            data-testid="model-group-title"
                          >
                            <span className="min-w-0 truncate">
                              {/* Never a raw id ("moonshotai"): the provider's heading, the maker's name, else a plain one. */}
                              {group.title ??
                                vendorName(group.vendor) ??
                                t("Other models")}
                            </span>
                          </p>
                        ) : null}
                        {group.models.map((model) => {
                          const currentPick =
                            model.id === selected.id &&
                            (model.account?.id ?? null) ===
                              (selected.account?.id ?? null);
                          const isDefault =
                            model.id === defaultModel?.id &&
                            (model.account?.id ?? null) ===
                              (defaultModel?.account?.id ?? null);
                          const mayNotBeInPlan =
                            model.notInPlan !== true &&
                            activeAccount?.vendor === "claude-code" &&
                            model.provider !== "claude-code";
                          /*
                           * A MODEL THE ACCOUNT'S PLAN REFUSES (#379 R04). Marked and disabled
                           * rather than hidden: the listing is the provider's public catalogue, so
                           * it says nothing about the plan, and a row that vanished from a picker
                           * somebody was reading looks like a bug. Choosing it would fail on the
                           * first message with a remedy that is not "try again".
                           */
                          const refused = model.notInPlan === true;
                          return (
                            /* No hover tip with the name (CEO, #401): the names fit whole now. */
                            <button
                              aria-disabled={refused || undefined}
                              aria-selected={currentPick}
                              className={
                                refused
                                  ? `${ROW} cursor-not-allowed opacity-60`
                                  : ROW
                              }
                              disabled={refused}
                              key={model.id}
                              onClick={() => choose(model)}
                              role="option"
                              type="button"
                            >
                              <RadioMark checked={currentPick} />
                              <span className="min-w-0 flex-1 truncate text-left">
                                {model.label}
                              </span>
                              {refused ? (
                                <span className="shrink-0 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                                  {t("Not in your plan")}
                                </span>
                              ) : mayNotBeInPlan ? (
                                <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                  {t("May not be in your plan")}
                                </span>
                              ) : null}
                              {model.isNew && newDistinguishes ? (
                                <span className="shrink-0 rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[11px] text-sky-700 dark:text-sky-300">
                                  {t("New")}
                                </span>
                              ) : null}
                              {isDefault ? (
                                <span className="shrink-0 text-muted-foreground text-xs">
                                  {t("Default")}
                                </span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    ))
                  )}
                </div>
                {!query.trim() && older.length > 0 ? (
                  <div className="border-t p-1.5">
                    <Button
                      /*
                       * GHOST, NOT THE DEFAULT VARIANT. A `Button` with no variant is filled with the
                       * primary colour, so this one line was a solid dark bar across the popup — read
                       * as the selected row rather than as a section to open. It is a quiet row.
                       */
                      className="h-8 w-full justify-between px-2 text-muted-foreground text-xs"
                      onClick={() => setOlderOpen((shown) => !shown)}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      <span>
                        {t("Older models")}
                        <span className="ml-1.5 rounded-full bg-muted px-1.5 py-0.5 text-[11px] tabular-nums">
                          {older.length}
                        </span>
                      </span>
                      <IconChevronDown
                        aria-hidden
                        className={
                          olderOpen ? "size-3.5 rotate-180" : "size-3.5"
                        }
                      />
                    </Button>
                  </div>
                ) : null}
                {/*
                 * SPEED, apart from the list. It exists only when the model says so; no provider fills
                 * it today, so the row is not drawn rather than drawn empty.
                 */}
                {speeds.length > 0 ? (
                  <div className="flex flex-col gap-2 border-t px-3 py-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground text-xs">
                        {t("Speed")}
                      </span>
                      <Select
                        onValueChange={() => undefined}
                        value={selected.defaultSpeed ?? DEFAULT_SPEED}
                      >
                        <SelectTrigger aria-label={t("Speed")} size="sm">
                          <SelectValue>
                            {selected.defaultSpeed
                              ? speedLabel(selected.defaultSpeed)
                              : t("Default")}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {speeds.map((speed) => (
                            <SelectItem key={speed} value={speed}>
                              {speedLabel(speed)}
                            </SelectItem>
                          ))}
                          {!selected.defaultSpeed ? (
                            <SelectItem value={DEFAULT_SPEED}>
                              {t("Default")}
                            </SelectItem>
                          ) : null}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                ) : null}
              </div>
              {effortList}
            </div>
          </PopoverContent>
        </Popover>
      </TooltipTrigger>
      <TooltipContent
        className="pointer-events-none"
        positionerClassName="pointer-events-none"
      >
        {selected.label}
      </TooltipContent>
    </Tooltip>
  );
}
