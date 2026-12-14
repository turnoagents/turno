import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import { IconCheck, IconChevronDown, IconCpu } from "@tabler/icons-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChooseModelButton } from "@/components/models/choose-model";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
} from "@/components/ui/combobox";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { type ModelAccountGroup, modelAccounts } from "@/lib/models/accounts";
import {
  effortLabel,
  type ModelPick,
  shownEffort,
  switchModel,
  thinks,
} from "@/lib/models/effort";
import type { ModelCatalogue, ModelOption } from "@/lib/models/queries";
import { cn } from "@/lib/utils";

/** The composer's message box around `inside`, if it is in one. */
function messageBox(inside: HTMLElement | null): HTMLElement | null {
  return (
    inside
      ?.closest('[data-slot="composer"]')
      ?.querySelector<HTMLElement>(
        '[data-slot="composer-input"] [role="textbox"]',
      ) ?? null
  );
}

/** One row of the popup: a model, or a thinking effort for the model in use. */
type Choice =
  | { kind: "model"; model: ModelOption }
  | {
      kind: "effort";
      /** Null is the model's own default, offered as its own row when nobody knows what it is. */
      effort: string | null;
      label: string;
    };

type ChoiceGroup = { value: "models" | "thinking"; items: Choice[] };

const sameChoice = (a: Choice, b: Choice) =>
  a.kind === "model"
    ? b.kind === "model" &&
      a.model.id === b.model.id &&
      (a.model.account?.id ?? null) === (b.model.account?.id ?? null)
    : b.kind === "effort" && a.effort === b.effort;

/** The key of a model row: two accounts can list one id, and the row must say which. */
const modelKey = (model: ModelOption) =>
  `${model.account?.id ?? "installation"}:${model.id}`;

/**
 * The word beside OpenBot's own model, and beside a model's own effort: quiet text at the row's end,
 * in one style on every row, so it reads on the highlighted row too (a filled tag once matched the
 * highlight and vanished). The row's own right padding keeps it clear of the check.
 */
function DefaultTag() {
  const { t } = useTranslation();
  return (
    <span className="ml-auto shrink-0 pr-5 text-muted-foreground text-xs">
      {t("Default")}
    </span>
  );
}

/**
 * The model a conversation's Bot answers on, and how hard it thinks, picked in the composer.
 *
 * A quiet icon button in the controls row, a CPU and a chevron, rather than the model's mark and
 * name: the row has the send and dictation controls to fit, and a name of any length crowded them.
 * The tooltip and the button's accessible name say the model and its effort ("GPT-6.1 Terra ·
 * High"). The popup is searchable, because a provider's own list runs to dozens,
 * newest first as the server sends it, with OpenBot's own model marked.
 *
 * PICKING A MODEL THAT TAKES NO EFFORT CLOSES IT, as a menu closes, and puts the person back in
 * the message box. Picking one that does keeps it open ON ITS EFFORTS ALONE: the models and the
 * search go, so the popup is the small "Thinking" column and nothing in it is another model.
 * Picking an effort then closes it, back to the message box. On Windows the popup once stayed open
 * on both columns after a model was picked, and the person's next click, meant for the message
 * box, landed on another model in the list: two testers ended up on a model they never chose. Esc
 * and a click outside close it too; reopened, it shows both columns again.
 *
 * TWO COLUMNS, ONE LIST, as T3 Code lays it out: the search and the models on the left, and the
 * model in use's efforts in a "Thinking" column on the right. A listbox option cannot hold a second
 * control, so the efforts are a second group of the same listbox, placed beside the models by the
 * popup's grid (the list itself is `display: contents`). One list means one keyboard model: the
 * arrows run from the models into the efforts and Enter picks either, and a screen reader hears the
 * efforts as options in a labelled group. The models scroll on their own; the efforts stay put, and
 * stay while a search is typed, since a search only ever looks for a model. A model that takes no
 * effort has no column, and the popup is one column wide.
 *
 * Renders nothing when there is nothing to pick: a plan, a provider that could not be read, or an
 * allowlist that leaves one model.
 */
export function ModelPicker({
  catalogue,
  value,
  onChange,
  onConnect,
  disabled,
  saving,
  className,
}: {
  catalogue: ModelCatalogue | undefined;
  value: ModelPick | undefined;
  onChange: (pick: ModelPick) => void;
  /** Where to connect an AI when the catalogue names no model that can run. */
  onConnect?: () => void;
  disabled?: boolean;
  /** A pick is being saved: the picker shows it and holds still until the save settles. */
  saving?: boolean;
  className?: string;
}) {
  if (!catalogue) return null;
  /*
   * NO MODEL TO NAME. See `ChooseModelButton`: with no credential behind it, the catalogue's
   * default is a name this deployment cannot run, and the composer must not offer it as if it
   * could. The one useful control there is the way to connect one.
   */
  if (catalogue.usable === false)
    return <ChooseModelButton className={className} onConnect={onConnect} />;
  if (!value) return null;
  const sameId = catalogue.models.filter((model) => model.id === value.model);
  const selected =
    (value.accountId
      ? sameId.find((model) => model.account?.id === value.accountId)
      : undefined) ??
    sameId[0] ??
    catalogue.models.find((model) => model.id === catalogue.default);
  if (!selected) return null;
  return (
    <Picker
      catalogue={catalogue}
      className={className}
      disabled={disabled || saving || !catalogue.choosable}
      effort={value.model === selected.id ? value.effort : null}
      onChange={onChange}
      selected={selected}
    />
  );
}

function AccountTabs({
  accounts,
  activeId,
  onChoose,
}: {
  accounts: readonly ModelAccountGroup[];
  activeId: string | null;
  onChoose: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  const strip = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ left: false, right: false });

  /*
   * THE ACCOUNT TABS, when they do not fit, say so at the edge that has more. The fade is a mask
   * in the popup's own surface token, so it is the same quiet gradient in both themes; the active
   * tab is brought into view on opening, and the strip never shows its scrollbar.
   */
  useEffect(() => {
    const count = accounts.length;
    if (count < 2) return;
    const element = strip.current;
    if (!element) return;
    const wanted = activeId ?? "installation";
    const active =
      [...element.querySelectorAll<HTMLElement>('[role="tab"]')].find(
        (tab) => tab.dataset.accountId === wanted,
      ) ?? null;
    active?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    const measure = () => {
      const max = element.scrollWidth - element.clientWidth;
      const left = element.scrollLeft > 1;
      const right = max > 1 && element.scrollLeft < max - 1;
      setFade((current) =>
        current.left === left && current.right === right
          ? current
          : { left, right },
      );
    };
    measure();
    const frame =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(measure)
        : 0;
    element.addEventListener("scroll", measure, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      if (frame && typeof cancelAnimationFrame === "function")
        cancelAnimationFrame(frame);
      element.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [activeId, accounts.length]);

  const mask =
    fade.left || fade.right
      ? {
          maskImage: `linear-gradient(to right, ${
            fade.left
              ? "transparent 0, var(--popover) 24px"
              : "var(--popover) 0"
          }${fade.right ? ", var(--popover) calc(100% - 24px), transparent 100%" : ", var(--popover) 100%"})`,
          WebkitMaskImage: `linear-gradient(to right, ${
            fade.left
              ? "transparent 0, var(--popover) 24px"
              : "var(--popover) 0"
          }${fade.right ? ", var(--popover) calc(100% - 24px), transparent 100%" : ", var(--popover) 100%"})`,
        }
      : undefined;

  return (
    <div
      aria-label={t("Accounts")}
      className="no-scrollbar flex shrink-0 gap-1 overflow-x-auto border-b p-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      ref={strip}
      role="tablist"
      style={mask}
    >
      {accounts.map((account) => {
        const active = account.id === activeId;
        return (
          <button
            aria-selected={active}
            className={cn(
              "h-8 max-w-40 shrink-0 rounded-md px-2.5 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "bg-muted font-medium"
                : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
            )}
            data-account-id={account.id ?? "installation"}
            key={account.id ?? "installation"}
            onClick={() => onChoose(account.id)}
            role="tab"
            title={account.label || t("Company AI")}
            type="button"
          >
            <span className="block truncate">
              {account.label || t("Company AI")}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function Picker({
  catalogue,
  selected,
  effort,
  onChange,
  disabled,
  className,
}: {
  catalogue: ModelCatalogue;
  selected: ModelOption;
  effort: string | null;
  onChange: (pick: ModelPick) => void;
  disabled?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const { contains } = ComboboxPrimitive.useFilter();
  /** What is typed in the search, to say when no model matches: the efforts always do. */
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  /** A choice was just picked: the close it asks for puts focus in the message box. */
  const picked = useRef(false);
  /*
   * A model that thinks was just picked: the close that press asks for is turned down, and the
   * popup shows that model's efforts alone (`effortStep`) until it closes.
   */
  const stayOpen = useRef(false);
  const [effortStep, setEffortStep] = useState(false);
  /*
   * WHICH ACCOUNT'S MODELS ARE SHOWN (#544). The popup opens on the account of the model in use;
   * a person browsing another account changes only what the list shows, not the saved pair.
   */
  const [chosenAccount, setChosenAccount] = useState<string | null | undefined>(
    undefined,
  );
  const accounts = useMemo(() => modelAccounts(catalogue), [catalogue]);
  const selectedAccountId = selected.account?.id ?? null;
  const activeAccount: ModelAccountGroup | undefined =
    chosenAccount === undefined
      ? (accounts.find((group) => group.id === selectedAccountId) ??
        accounts[0])
      : (accounts.find((group) => group.id === chosenAccount) ?? accounts[0]);
  const accountModels = activeAccount?.models ?? catalogue.models;
  /** The thinking column belongs to the model in use, not to the account being browsed. */
  const selectedInAccount = (activeAccount?.id ?? null) === selectedAccountId;
  const current: Choice = useMemo(
    () => ({ kind: "model", model: selected }),
    [selected],
  );
  /** The effort the model will run at, chosen or its own: the row that carries the check. */
  const running = shownEffort(selected, effort) ?? null;
  const defaultModel = catalogue.models.find(
    (model) => model.id === catalogue.default,
  );
  const isDefault = (model: ModelOption) =>
    model.id === defaultModel?.id &&
    (model.account?.id ?? null) === (defaultModel?.account?.id ?? null);
  /*
   * A Claude plan's own list says which models it covers. A row from the public listing under that
   * plan is not known to be covered: it may work, but the picker does not promise it.
   */
  const mayNotBeInPlan = (model: ModelOption) =>
    model.notInPlan !== true &&
    activeAccount?.vendor === "claude-code" &&
    model.provider !== "claude-code";
  const groups = useMemo((): ChoiceGroup[] => {
    const models: ChoiceGroup = {
      value: "models",
      items: accountModels.map((model) => ({ kind: "model", model })),
    };
    if (!selectedInAccount || !thinks(selected)) return [models];
    const efforts: Choice[] = (selected.efforts ?? []).map((level) => ({
      kind: "effort",
      effort: level,
      label: effortLabel(level),
    }));
    // A provider that does not say which effort is its default still has one: offer it by name.
    if (!selected.defaultEffort)
      efforts.unshift({ kind: "effort", effort: null, label: t("Default") });
    const thinking: ChoiceGroup = { value: "thinking", items: efforts };
    return effortStep ? [thinking] : [models, thinking];
  }, [accountModels, selected, selectedInAccount, effortStep, t]);

  const matches = (model: ModelOption, typed: string) =>
    contains(model.label, typed) || contains(model.id, typed);
  const noModels =
    (query.trim() !== "" &&
      !accountModels.some((model) => matches(model, query))) ||
    (query.trim() === "" && accountModels.length === 0);
  const twoColumns = groups.length > 1;
  /** On the efforts alone: only the "Thinking" column shows. */
  const effortsOnly = effortStep && thinks(selected);

  const effortText = running ? effortLabel(running) : null;
  const accountText = selected.account?.label ?? null;
  const shown = [selected.label, effortText, accountText]
    .filter((part): part is string => Boolean(part))
    .join(" · ");

  return (
    <Combobox<Choice>
      disabled={disabled}
      // A search looks for a model; the efforts belong to the model in use and stay in their column.
      filter={(choice, typed) =>
        choice.kind === "effort" || matches(choice.model, typed)
      }
      isItemEqualToValue={sameChoice}
      items={groups}
      itemToStringLabel={(choice) =>
        choice.kind === "model" ? choice.model.label : choice.label
      }
      onInputValueChange={setQuery}
      onOpenChange={(next, details) => {
        if (next) setChosenAccount(undefined);
        const keep =
          !next && stayOpen.current && details.reason === "item-press";
        stayOpen.current = false;
        if (keep) {
          setEffortStep(true);
          return;
        }
        // Opened or closed: both columns, the next time it shows.
        setEffortStep(false);
        setOpen(next);
      }}
      onValueChange={(choice) => {
        if (!choice) return;
        stayOpen.current = choice.kind === "model" && thinks(choice.model);
        picked.current = !stayOpen.current;
        onChange(
          choice.kind === "model"
            ? switchModel({ model: selected.id, effort }, choice.model)
            : {
                model: selected.id,
                effort: choice.effort,
                ...(selected.account ? { accountId: selected.account.id } : {}),
              },
        );
      }}
      open={open}
      value={current}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            /*
             * Base UI's trigger rather than `ComboboxTrigger`, which draws its own larger chevron:
             * this one is a ghost button like its neighbours in the row.
             */
            <ComboboxPrimitive.Trigger
              ref={trigger}
              aria-label={
                effortText
                  ? t("Model: {{model}}, thinking: {{effort}}", {
                      model: selected.label,
                      effort: effortText,
                    })
                  : t("Model: {{model}}", { model: selected.label })
              }
              className={cn(
                "h-8 shrink-0 gap-1 px-2 font-normal text-muted-foreground",
                className,
              )}
              data-slot="composer-model"
              render={<Button size="sm" type="button" variant="ghost" />}
              nativeButton
            >
              {/* A control icon, not the maker's mark: no model row carries a logo (#393). */}
              <IconCpu aria-hidden className="size-4" />
              {!catalogue.choosable ? (
                <span className="hidden max-w-40 truncate sm:inline">
                  {selected.label}
                </span>
              ) : null}
              <IconChevronDown
                aria-hidden
                className="hidden size-3.5 shrink-0 sm:block"
              />
            </ComboboxPrimitive.Trigger>
          }
        />
        <TooltipContent side="top">{shown}</TooltipContent>
      </Tooltip>
      <ComboboxContent
        align="start"
        className={cn(
          "flex flex-col overflow-hidden rounded-xl border border-border shadow-[0_4px_16px_rgb(0_0_0/0.1),0_1px_3px_rgb(0_0_0/0.06)] ring-0",
          accounts.length > 1
            ? // Grow for the account row; past the limit, the row scrolls with an edge fade.
              "w-[min(42rem,calc(100vw-1rem))]"
            : effortsOnly
              ? "w-44"
              : twoColumns
                ? // 34rem; on a phone one column, so the longest name fits whole (#393).
                  "w-[min(34rem,calc(100vw-1rem))]"
                : "w-72",
        )}
        // After a pick, the message box, where the person goes next; otherwise back to the trigger.
        finalFocus={() => {
          const toMessage = picked.current;
          picked.current = false;
          return (toMessage && messageBox(trigger.current)) || true;
        }}
        side="top"
        sideOffset={8}
      >
        {accounts.length > 1 ? (
          <AccountTabs
            accounts={accounts}
            activeId={activeAccount?.id ?? null}
            onChoose={(id) => {
              setChosenAccount(id);
              setEffortStep(false);
            }}
          />
        ) : null}
        <div
          className={cn(
            "grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] *:data-[slot=input-group]:m-2 *:data-[slot=input-group]:mb-1 *:data-[slot=input-group]:h-10",
            effortsOnly
              ? "grid-cols-1"
              : twoColumns
                ? "grid-cols-[minmax(0,1fr)_10.5rem] max-sm:grid-cols-1 max-sm:grid-rows-[auto_minmax(0,1fr)_auto]"
                : "grid-cols-1",
          )}
        >
          <ComboboxInput
            // On the efforts alone there is no model to search for: it stays only to keep the keys.
            className={effortsOnly ? "sr-only" : "col-start-1 row-start-1"}
            placeholder={t("Search models")}
            showTrigger={false}
          />
          {noModels && !effortsOnly ? (
            <p className="col-start-1 row-start-2 px-3 py-6 text-center text-muted-foreground text-sm">
              {activeAccount?.needsReconnect
                ? t("This account needs to be connected again.")
                : activeAccount?.modelsListed === false
                  ? t(
                      "This account's models couldn't be read. Try again in a moment.",
                    )
                  : t("No models match.")}
            </p>
          ) : null}
          <ComboboxList className="contents">
            {(group: ChoiceGroup) =>
              group.value === "models" ? (
                <ComboboxGroup
                  aria-label={t("Models")}
                  className="no-scrollbar col-start-1 row-start-2 max-h-[min(20rem,calc(var(--available-height)-4rem))] min-h-0 scroll-py-1 overflow-y-auto overscroll-contain p-1.5 pt-0.5"
                  items={group.items}
                  key="models"
                >
                  <ComboboxCollection>
                    {(choice: Choice) =>
                      choice.kind === "model" ? (
                        <ComboboxItem
                          aria-disabled={
                            choice.model.notInPlan === true || undefined
                          }
                          // `pl` only: the item keeps its own right padding, where the check sits.
                          className={cn(
                            "h-8 gap-2.5 pl-2.5",
                            choice.model.notInPlan === true &&
                              "cursor-not-allowed opacity-60",
                          )}
                          disabled={choice.model.notInPlan === true}
                          key={modelKey(choice.model)}
                          value={choice}
                        >
                          <span className="min-w-0 flex-1 truncate">
                            {choice.model.label}
                          </span>
                          {choice.model.notInPlan === true ? (
                            <span className="shrink-0 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                              {t("Not in your plan")}
                            </span>
                          ) : mayNotBeInPlan(choice.model) ? (
                            <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                              {t("May not be in your plan")}
                            </span>
                          ) : null}
                          {isDefault(choice.model) ? <DefaultTag /> : null}
                        </ComboboxItem>
                      ) : null
                    }
                  </ComboboxCollection>
                </ComboboxGroup>
              ) : (
                <ComboboxGroup
                  className={cn(
                    "min-h-0 overflow-y-auto p-1.5",
                    effortsOnly
                      ? "col-start-1 row-span-2 row-start-1"
                      : // On a phone it sits under the list, so the names keep the whole width (#393).
                        "col-start-2 row-span-2 row-start-1 border-l max-sm:col-start-1 max-sm:row-span-1 max-sm:row-start-3 max-sm:border-t max-sm:border-l-0",
                  )}
                  items={group.items}
                  key="thinking"
                >
                  {/*
                   * Headed with the model it belongs to, as the column beside a list of models. The
                   * name sits outside the label, so the group is still called "Thinking".
                   */}
                  <div className="flex h-10 items-center gap-2 px-2.5">
                    <ComboboxLabel className="p-0">
                      {t("Thinking")}
                    </ComboboxLabel>
                    <span
                      aria-hidden
                      className="ml-auto min-w-0 truncate text-muted-foreground text-xs"
                    >
                      {selected.label}
                    </span>
                  </div>
                  <ComboboxCollection>
                    {(choice: Choice) =>
                      choice.kind === "effort" ? (
                        <ComboboxItem
                          // The combobox's own value is the model, so an effort says itself whether
                          // it is the one in use, and draws its own check where the model's sits.
                          aria-selected={choice.effort === running}
                          className="h-8 pl-2.5"
                          key={choice.effort ?? "default"}
                          value={choice}
                        >
                          <span className="min-w-0 truncate">
                            {choice.label}
                          </span>
                          {choice.effort !== null &&
                          choice.effort === selected.defaultEffort ? (
                            <DefaultTag />
                          ) : null}
                          {choice.effort === running ? (
                            <span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
                              <IconCheck />
                            </span>
                          ) : null}
                        </ComboboxItem>
                      ) : null
                    }
                  </ComboboxCollection>
                </ComboboxGroup>
              )
            }
          </ComboboxList>
        </div>
      </ComboboxContent>
    </Combobox>
  );
}
