import {
  IconBook,
  IconCalendarTime,
  IconChevronDown,
  IconChevronRight,
  IconFileText,
  IconFolder,
  IconGauge,
  IconLock,
  IconShare,
  IconShield,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { AppearanceButton } from "@/components/agents/appearance-dialog";
import { connectorNames } from "@/components/bot-profile/access";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useWide } from "@/hooks/use-wide";
import {
  accessSummary,
  countLabel,
  instructionsSummary,
  memorySummary,
  savedSummary,
} from "@/lib/agents/bot-summaries";
import { agentFormSchema, profileUpdateInput } from "@/lib/agents/form";
import {
  type AgentFallback,
  updateAgentMutationOptions,
  updateAgentRoutingMutationOptions,
} from "@/lib/agents/mutations";
import {
  agentQueryOptions,
  type AgentProfile as Profile,
} from "@/lib/agents/queries";
import { approvalInboxOptions, ruleCoversBot } from "@/lib/approvals";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersHermesLearning,
  useOffersMemory,
} from "@/lib/deployment/queries";
import { icons } from "@/lib/icons";
import { agentKnowledgeBasesQueryOptions } from "@/lib/knowledge/queries";
import { hermesMemoriesQueryOptions } from "@/lib/learning/hermes";
import { memorySourcesQueryOptions } from "@/lib/memory";
import { groupModelsByProvider } from "@/lib/models/by-provider";
import { effortLabel } from "@/lib/models/effort";
import {
  conversationModelQueryOptions,
  type ModelCatalogue,
  type ModelOption,
  modelCatalogueQueryOptions,
} from "@/lib/models/queries";
import { agentPluginsQueryOptions } from "@/lib/plugins/queries";
import { proactiveSettingsQueryOptions } from "@/lib/proactive";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";

type IdentityField = "name" | "title" | "roleDescription";

export function EditableIdentity({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(() => ({
    name: profile.name,
    title: profile.title,
    roleDescription: profile.roleDescription,
  }));
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  const [error, setError] = useState("");
  const latest = useRef(profile);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);
  const failures = useRef(new Map<IdentityField, string>());
  const versions = useRef<Record<IdentityField, number>>({
    name: 0,
    title: 0,
    roleDescription: 0,
  });
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const save = (field: IdentityField) => {
    const version = ++versions.current[field];
    const parsed = agentFormSchema.shape[field].safeParse(draft[field]);
    if (!parsed.success) {
      const message = t(
        parsed.error.issues[0]?.message ?? "Check this field and try again.",
      );
      failures.current.set(field, message);
      setError(message);
      setState("error");
      return;
    }
    const value = parsed.data;
    setDraft((current) => ({ ...current, [field]: value }));
    pending.current += 1;
    setState("saving");
    queue.current = queue.current
      .catch(() => {})
      .then(async () => {
        try {
          if (latest.current[field] !== value) {
            latest.current = await update.mutateAsync({
              agentId: profile.id,
              input: profileUpdateInput(latest.current, { [field]: value }),
            });
          }
          if (versions.current[field] === version)
            failures.current.delete(field);
        } catch {
          if (versions.current[field] === version)
            failures.current.set(field, t("Couldn't save. Try again."));
        } finally {
          pending.current -= 1;
          if (pending.current === 0) {
            const failure = failures.current.values().next().value;
            setError(failure ?? "");
            setState(failure ? "error" : "saved");
          }
        }
      });
  };
  /*
   * THE FIELD LOOKS LIKE A FIELD (CEO 15/11, #130). It used to be transparent with no border, so
   * nothing on the page said "you can type here" until the pointer happened to cross it. A sunken
   * plate — a faint tint, not a white box — tells the eye where the editable area is while staying
   * quieter than the content itself, and the padding is one line tight: these are a name and a
   * sentence, not a document. The three fields are one family: the same plate, the same quiet
   * focus (a thin border and a soft halo, never a heavy outline), centered under the face, and the
   * description has no resize grip because it grows with what is typed.
   */
  const inputClass =
    "w-full rounded-md border border-transparent bg-muted/50 px-2.5 py-1.5 text-center transition-colors hover:border-border focus:outline-none focus-visible:border-ring/60 focus-visible:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/15";
  return (
    <>
      <label className="sr-only" htmlFor="agent-inline-name">
        {t("Name")}
      </label>
      <input
        id="agent-inline-name"
        className={`${inputClass} text-xl font-semibold`}
        value={draft.name}
        onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        onBlur={() => save("name")}
      />
      <label className="sr-only" htmlFor="agent-inline-title">
        {t("Title")}
      </label>
      <input
        id="agent-inline-title"
        className={`${inputClass} text-sm text-muted-foreground`}
        value={draft.title}
        onChange={(event) => setDraft({ ...draft, title: event.target.value })}
        onBlur={() => save("title")}
      />
      <label className="sr-only" htmlFor="agent-inline-description">
        {t("What it does")}
      </label>
      <textarea
        id="agent-inline-description"
        className={`${inputClass} field-sizing-content min-h-[3.25rem] resize-none text-sm leading-snug text-pretty`}
        rows={2}
        value={draft.roleDescription}
        onChange={(event) =>
          setDraft({ ...draft, roleDescription: event.target.value })
        }
        onBlur={() => save("roleDescription")}
      />
      <p
        className="min-h-4 text-xs text-muted-foreground"
        role={state === "error" ? "alert" : "status"}
      >
        {state === "saving"
          ? t("Saving…")
          : state === "saved"
            ? t("Saved")
            : error}
      </p>
    </>
  );
}

const KNOWN_VENDORS: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  xai: "xAI",
  mistral: "Mistral",
  meta: "Meta",
  deepseek: "DeepSeek",
  qwen: "Qwen",
  moonshot: "Kimi",
  zai: "Z.AI",
};
const isKnownVendor = (vendor: string) => vendor in KNOWN_VENDORS;
const vendorName = (vendor: string) => KNOWN_VENDORS[vendor] ?? vendor;

function modelLabel(
  catalogue: ModelCatalogue | undefined,
  pick?: string | null,
) {
  if (!pick) return null;
  const model = catalogue?.models.find((item) => item.id === pick);
  return model?.label ?? pick;
}

/**
 * The Bot's own model, edited in place from the panel. The conversation's pick wins over it, so the
 * row says which one is answering here instead of presenting a conversation choice as the Bot's.
 *
 * The picker groups what the catalogue offers by the vendor whose account serves it, the same way
 * the accounts page does. One provider's listing is what the server exposes today; the grouping
 * keeps the same shape when the multi-account listing arrives.
 */
export function AgentModelRow({
  profile,
  channelId,
}: {
  profile: Profile;
  channelId?: string;
}) {
  const { t } = useTranslation();
  const wide = useWide();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const catalogue = useQuery(modelCatalogueQueryOptions());
  const conversation = useQuery({
    ...conversationModelQueryOptions(channelId ?? ""),
    enabled: Boolean(channelId),
  });
  const save = useMutation(updateAgentRoutingMutationOptions(queryClient));
  const listing =
    catalogue.data && Array.isArray(catalogue.data.models)
      ? catalogue.data
      : undefined;
  const models = listing?.models ?? [];
  /*
   * NOTHING TO NAME. The catalogue always carries the installation's configured model, even with no
   * credential to run it; showing or offering it here would describe an AI this deployment cannot
   * reach. The row becomes the way to connect one, as in the conversation header.
   */
  if (listing?.usable === false)
    return (
      <a
        className="flex min-h-9 w-full items-center justify-between gap-3 rounded-sm border-b border-border/60 py-1.5 text-left text-sm outline-none last:border-b-0 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        href="/settings/ai"
      >
        <span className="min-w-0 truncate">{t("Model")}</span>
        <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground text-xs">
          <span className="max-w-40 truncate">{t("Choose a model")}</span>
          <IconChevronRight aria-hidden className="size-3.5" />
        </span>
      </a>
    );
  const current = profile.model?.model
    ? (modelLabel(listing, profile.model.model) ?? profile.model.model)
    : t("Default");
  const inConversation = modelLabel(listing, conversation.data?.model);
  const differs =
    !!inConversation &&
    inConversation !== current &&
    !!conversation.data?.model;
  const matches = (model: ModelOption) => {
    const needle = query.trim().toLowerCase();
    return (
      !needle ||
      model.label.toLowerCase().includes(needle) ||
      model.id.toLowerCase().includes(needle)
    );
  };
  // A pool that serves several makers (a gateway) is one group, named after the pool, not after whichever maker came first.
  const vendorOf = (pool: string) => {
    const inPool = models.filter(
      (model) => (model.provider ?? listing?.provider) === pool,
    );
    return new Set(inPool.map((model) => model.vendor)).size === 1
      ? (inPool[0]?.vendor ?? pool)
      : pool;
  };
  const groupTitle = (group: { provider: string; models: ModelOption[] }) =>
    isKnownVendor(group.provider)
      ? vendorName(group.provider)
      : (group.models[0]?.account?.label ?? vendorName(group.provider));
  const groups = listing
    ? groupModelsByProvider(listing, vendorOf)
        .map((group) => ({
          ...group,
          models: group.models.filter(matches),
        }))
        .filter((group) => group.models.length > 0)
    : [];
  const choose = (model: ModelOption | null) => {
    save.mutate(
      {
        agentId: profile.id,
        model: model
          ? {
              provider: model.provider ?? listing?.provider ?? "",
              model: model.id,
              accountId: model.account?.id ?? null,
              effort: model.defaultEffort ?? null,
            }
          : null,
      },
      { onSuccess: () => setOpen(false) },
    );
  };
  return (
    <>
      <button
        className="flex min-h-9 w-full items-center justify-between gap-3 rounded-sm border-b border-border/60 py-1.5 text-left text-sm outline-none last:border-b-0 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setOpen(true)}
        type="button"
      >
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{t("Model")}</span>
          {differs ? (
            <span className="truncate text-muted-foreground text-xs">
              {t("In this conversation: {{model}}", {
                model: inConversation,
              })}
            </span>
          ) : null}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground text-xs">
          <span className="max-w-40 truncate">{current}</span>
          <IconChevronDown aria-hidden className="size-3.5" />
        </span>
      </button>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (!next) {
            setQuery("");
            save.reset();
          }
          setOpen(next);
        }}
      >
        <SheetContent
          side={wide ? "right" : "bottom"}
          className={wide ? "sm:max-w-sm" : "max-h-[85svh]"}
        >
          <SheetHeader>
            <SheetTitle>{t("Model")}</SheetTitle>
            <SheetDescription>
              {t(
                "The model this agent uses when the conversation has no choice of its own.",
              )}
            </SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4">
            <Input
              aria-label={t("Search models")}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("Search models")}
              value={query}
            />
            <button
              aria-pressed={!profile.model}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
              disabled={save.isPending}
              onClick={() => choose(null)}
              type="button"
            >
              <Icon
                className="text-muted-foreground"
                icon={icons.computer.model}
                size={16}
              />
              <span className="min-w-0 flex-1 truncate">
                {t("Use the installation default")}
              </span>
              {!profile.model ? (
                <Icon icon={icons.approval.allow} size={14} />
              ) : null}
            </button>
            {groups.map((group) => (
              <section key={group.provider} className="flex flex-col gap-1">
                <h3 className="flex items-center gap-2 px-2 pt-2 text-muted-foreground text-xs">
                  {/* No logo on a heading either (#393); a pool of several makers is named by its account. */}
                  {groupTitle(group)}
                </h3>
                {group.models.map((model) => {
                  const selected = profile.model?.model === model.id;
                  return (
                    <button
                      aria-pressed={selected}
                      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                      disabled={save.isPending}
                      key={`${group.provider}:${model.id}`}
                      onClick={() => choose(model)}
                      type="button"
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {model.label}
                      </span>
                      {model.account &&
                      model.account.label !== groupTitle(group) ? (
                        <span className="max-w-28 truncate text-muted-foreground text-xs">
                          {model.account.label}
                        </span>
                      ) : null}
                      {selected ? (
                        <Icon icon={icons.approval.allow} size={14} />
                      ) : null}
                    </button>
                  );
                })}
              </section>
            ))}
            {!listing ? (
              <Skeleton className="h-24 w-full" />
            ) : groups.length === 0 ? (
              <p className="px-2 py-4 text-center text-muted-foreground text-sm">
                {t("No models match.")}
              </p>
            ) : null}
            {save.error ? (
              <p className="text-destructive text-sm" role="alert">
                {t("Couldn't save the model. Try again.")}
              </p>
            ) : null}
          </div>
          <SheetFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t("Close")}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  );
}

const DEFAULT_FALLBACK_EFFORT = "__default__";

/**
 * The backup queue, opened from the panel. The policy and the order are saved as they change; each
 * entry carries the effort that model thinks at, and the selector only offers what the catalogue
 * says that model takes. No effort: the model's own default.
 */
export function BackupModelsRow({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  const wide = useWide();
  const [open, setOpen] = useState(false);
  const [policy, setPolicy] = useState<"ask" | "auto">(
    profile.fallback?.policy ?? "ask",
  );
  const [order, setOrder] = useState<AgentFallback["order"]>(
    profile.fallback?.order ?? [],
  );
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const catalogue = useQuery(modelCatalogueQueryOptions());
  const save = useMutation(updateAgentRoutingMutationOptions(queryClient));
  const listing =
    catalogue.data && Array.isArray(catalogue.data.models)
      ? catalogue.data
      : undefined;
  const models = listing?.models ?? [];
  const main = profile.model?.model
    ? (modelLabel(listing, profile.model.model) ?? t("Installation default"))
    : t("Installation default");
  const openSheet = () => {
    setPolicy(profile.fallback?.policy ?? "ask");
    setOrder(profile.fallback?.order ?? []);
    setAdding(false);
    setQuery("");
    save.reset();
    setOpen(true);
  };
  const persist = (
    nextPolicy: "ask" | "auto",
    nextOrder: AgentFallback["order"],
  ) => {
    setPolicy(nextPolicy);
    setOrder(nextOrder);
    save.mutate({
      agentId: profile.id,
      fallback: { policy: nextPolicy, order: nextOrder },
    });
  };
  const optionFor = (entry: AgentFallback["order"][number]) =>
    models.find(
      (model) =>
        model.id === entry.model &&
        (model.provider ?? listing?.provider) === entry.provider &&
        (model.account?.id ?? null) === (entry.accountId ?? null),
    );
  const labelFor = (entry: AgentFallback["order"][number]) =>
    optionFor(entry)?.label ?? entry.model;
  const taken = (model: ModelOption) => {
    const provider = model.provider ?? listing?.provider ?? "";
    const accountId = model.account?.id ?? null;
    if (
      profile.model &&
      profile.model.model === model.id &&
      profile.model.provider === provider &&
      (profile.model.accountId ?? null) === accountId
    )
      return true;
    return order.some(
      (entry) =>
        entry.model === model.id &&
        entry.provider === provider &&
        (entry.accountId ?? null) === accountId,
    );
  };
  const matches = (model: ModelOption) => {
    const needle = query.trim().toLowerCase();
    return (
      !needle ||
      model.label.toLowerCase().includes(needle) ||
      model.id.toLowerCase().includes(needle)
    );
  };
  const add = (model: ModelOption) => {
    const next: AgentFallback["order"] = [
      ...order,
      {
        provider: model.provider ?? listing?.provider ?? "",
        model: model.id,
        accountId: model.account?.id ?? null,
        reasoningEffort: null,
      },
    ];
    setAdding(false);
    setQuery("");
    persist(policy, next);
  };
  const removeAt = (index: number) =>
    persist(
      policy,
      order.filter((_, position) => position !== index),
    );
  const setEffort = (index: number, effort: string | null) =>
    persist(
      policy,
      order.map((entry, position) =>
        position === index ? { ...entry, reasoningEffort: effort } : entry,
      ),
    );
  return (
    <>
      <button
        className="flex min-h-9 w-full items-center justify-between gap-3 rounded-sm border-b border-border/60 py-1.5 text-left text-sm outline-none last:border-b-0 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={openSheet}
        type="button"
      >
        <span className="min-w-0 truncate">{t("Backup models")}</span>
        <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground text-xs">
          <span>
            {order.length > 0
              ? t("{{count}} models", { count: order.length })
              : t("None")}
          </span>
          <IconChevronDown aria-hidden className="size-3.5" />
        </span>
      </button>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (!next) save.reset();
          setOpen(next);
        }}
      >
        <SheetContent
          side={wide ? "right" : "bottom"}
          className={wide ? "sm:max-w-sm" : "max-h-[85svh]"}
        >
          <SheetHeader>
            <SheetTitle>{t("Backup models")}</SheetTitle>
            <SheetDescription>
              {t(
                "What answers when the first model cannot. Each backup thinks at the effort you pick for it.",
              )}
            </SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4">
            <div className="rounded-md border border-border/60 px-3 py-2">
              <p className="text-muted-foreground text-xs">{t("Main model")}</p>
              <p className="truncate text-sm">{main}</p>
            </div>
            {order.map((entry, index) => {
              const option = optionFor(entry);
              const efforts = option?.efforts ?? [];
              return (
                <div
                  className="flex items-center gap-2 rounded-md border border-border/60 px-3 py-2"
                  key={`${entry.provider}:${entry.model}:${entry.accountId ?? ""}`}
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm">{labelFor(entry)}</span>
                    <span className="truncate text-muted-foreground text-xs">
                      {t("Backup {{position}}", { position: index + 1 })}
                      {option?.account?.label
                        ? ` · ${option.account.label}`
                        : null}
                    </span>
                  </span>
                  {efforts.length > 0 ? (
                    <Select
                      disabled={save.isPending}
                      onValueChange={(value) =>
                        setEffort(
                          index,
                          String(value) === DEFAULT_FALLBACK_EFFORT
                            ? null
                            : String(value),
                        )
                      }
                      value={entry.reasoningEffort ?? DEFAULT_FALLBACK_EFFORT}
                    >
                      <SelectTrigger
                        aria-label={t("Effort")}
                        className="h-7 w-32"
                        size="sm"
                      >
                        <SelectValue>
                          {entry.reasoningEffort
                            ? effortLabel(entry.reasoningEffort)
                            : t("Default")}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={DEFAULT_FALLBACK_EFFORT}>
                          {t("Default")}
                        </SelectItem>
                        {efforts.map((level) => (
                          <SelectItem key={level} value={level}>
                            {effortLabel(level)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : null}
                  <Button
                    aria-label={t("Remove")}
                    className="text-muted-foreground"
                    disabled={save.isPending}
                    onClick={() => removeAt(index)}
                    size="icon-xs"
                    type="button"
                    variant="ghost"
                  >
                    <Icon icon={icons.action.remove} size={14} />
                  </Button>
                </div>
              );
            })}
            {adding ? (
              <div className="flex flex-col gap-2 rounded-md border border-border/60 p-2">
                <Input
                  aria-label={t("Search models")}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t("Search models")}
                  value={query}
                />
                <div className="flex max-h-64 flex-col overflow-y-auto">
                  {models.filter((model) => !taken(model) && matches(model))
                    .length === 0 ? (
                    <p className="px-2 py-3 text-center text-muted-foreground text-sm">
                      {t("No models match.")}
                    </p>
                  ) : (
                    models
                      .filter((model) => !taken(model) && matches(model))
                      .map((model) => (
                        <button
                          className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                          disabled={save.isPending}
                          key={`${model.provider ?? listing?.provider}:${model.id}:${model.account?.id ?? ""}`}
                          onClick={() => add(model)}
                          type="button"
                        >
                          <span className="min-w-0 flex-1 truncate">
                            {model.label}
                          </span>
                          {model.account ? (
                            <span className="max-w-28 truncate text-muted-foreground text-xs">
                              {model.account.label}
                            </span>
                          ) : null}
                        </button>
                      ))
                  )}
                </div>
              </div>
            ) : (
              <Button
                className="justify-start"
                disabled={save.isPending || order.length >= 10}
                onClick={() => setAdding(true)}
                size="sm"
                type="button"
                variant="outline"
              >
                <Icon icon={icons.action.new} size={14} />
                {t("Add backup")}
              </Button>
            )}
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm">
                {t("When a model fails")}
              </legend>
              <label className="flex items-center gap-2 text-sm">
                <input
                  checked={policy === "ask"}
                  name="fallback-policy"
                  onChange={() => persist("ask", order)}
                  type="radio"
                />
                {t("Ask me first")}
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  checked={policy === "auto"}
                  name="fallback-policy"
                  onChange={() => persist("auto", order)}
                  type="radio"
                />
                {t("Switch automatically")}
              </label>
            </fieldset>
            {save.error ? (
              <p className="text-destructive text-sm" role="alert">
                {t("Couldn't save the model. Try again.")}
              </p>
            ) : null}
          </div>
          <SheetFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t("Close")}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  );
}

function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-full border border-border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground">
      {children}
    </span>
  );
}

function ProfileSkeleton() {
  return (
    <div className="flex w-full flex-col gap-5 p-5">
      <header className="flex flex-col items-center gap-3">
        <Skeleton className="size-16 shrink-0 rounded-full" />
        <div className="flex w-full flex-col items-center gap-1.5">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-4 w-28" />
        </div>
      </header>
      <div className="grid gap-2">
        <Skeleton className="h-3 w-10" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    </div>
  );
}

function Section({
  title,
  children,
  card = false,
}: {
  title: string;
  children: ReactNode;
  card?: boolean;
}) {
  return (
    <section className="grid gap-2">
      <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {title}
      </h2>
      {card ? (
        <div className="overflow-hidden rounded-[10px] border border-border">
          {children}
        </div>
      ) : (
        children
      )}
    </section>
  );
}

/** The details the Agent tab opens inside its own column, each with a "‹ Voltar" back row. */
export type PanelDetail =
  | "setup"
  | "access"
  | "routines"
  | "knowledge"
  | "memories"
  | "approvals";

/** One line of the panel: what it is, its answer for this Bot, and the page that changes it when there is one. */
function Row({
  label,
  value,
  to,
  href,
  agentId,
  onOpen,
  panel,
}: {
  label: string;
  value: ReactNode;
  /** Opens a detail inside the conversation's panel, so the conversation stays on screen. */
  onOpen?: (detail: PanelDetail) => void;
  /** The detail this row opens in the panel; without `onOpen` the row is a page link. */
  panel?: PanelDetail;
  /** A page outside this Bot's own routes, such as the person's usage. */
  href?: string;
  to?:
    | "/bots/$agentId/access"
    | "/bots/$agentId/memory"
    | "/bots/$agentId/approvals"
    | "/bots/$agentId/setup"
    | "/bots/$agentId/knowledge"
    | "/bots/$agentId/routines"
    | "/bots/$agentId/sharing";
  agentId: string;
}) {
  const route = panel ?? to?.split("/").at(-1);
  const RowIcon =
    route === "setup"
      ? IconFileText
      : route === "access"
        ? IconBook
        : route === "routines"
          ? IconCalendarTime
          : route === "memory" || route === "memories"
            ? IconBook
            : route === "knowledge"
              ? IconFolder
              : route === "sharing"
                ? IconShare
                : route === "approvals"
                  ? IconShield
                  : href
                    ? IconGauge
                    : IconLock;
  const body = (
    <>
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <RowIcon aria-hidden="true" className="size-4 shrink-0" />
        <span className="truncate">{label}</span>
      </span>
      <span className="flex min-w-0 max-w-[50%] shrink-0 items-center justify-end gap-2 text-xs text-muted-foreground">
        <span className="truncate">{value}</span>
        {(to || href) && (
          <IconChevronRight aria-hidden="true" className="size-4 shrink-0" />
        )}
      </span>
    </>
  );
  const className =
    "flex min-h-10 w-full items-center justify-between gap-3 border-b border-border/60 px-3 py-1.5 text-left text-sm last:border-b-0";
  if (onOpen && panel) {
    return (
      <button
        className={`${className} hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring`}
        onClick={() => onOpen(panel)}
        type="button"
      >
        {body}
      </button>
    );
  }
  return href ? (
    <a
      className={`${className} rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring`}
      href={href}
    >
      {body}
    </a>
  ) : to ? (
    <Link
      className={`${className} rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring`}
      params={{ agentId }}
      to={to}
    >
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}

/**
 * The Bot of this conversation, as the panel's Agent tab shows it: what it does and what is different
 * about THIS conversation, not what the sidebar already offers.
 *
 * A new conversation and "open this Bot" repeated the sidebar, and pin and delete are about the
 * conversation, so they live in the bar's More menu. What stays is what a person asks before they
 * trust a Bot with the next message: what it is for, which model and effort answer, which apps and
 * skills it can use, what it remembers and when it must ask first. Each row is the same answer the
 * Bot's own page gives (`bot-profile/settings-rows.tsx`) and opens it.
 */
export function AgentProfile({
  agentId,
  channelId,
  onOpen,
}: {
  agentId: string;
  onOpen?: (detail: PanelDetail) => void;
  /** The conversation this panel sits beside, which decides the model shown. */
  channelId?: string;
}) {
  const { t } = useTranslation();
  const agent = useQuery(agentQueryOptions(agentId));
  const plugins = useQuery(agentPluginsQueryOptions(agentId));
  const approvals = useQuery(approvalInboxOptions());
  const memory = useOffersMemory();
  // Hermes memories live in a Bot's profile files, and the route that serves them is mounted only
  // where the deployment runs Hermes learning. Asking for them wherever memory exists sent every
  // visit to a deployment without Hermes into a 404 (#377, D05).
  const hermes = useOffersHermesLearning();
  const sources = useQuery({ ...memorySourcesQueryOptions(), enabled: memory });
  const research = useQuery({
    ...proactiveSettingsQueryOptions(),
    enabled: memory,
  });
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  // The values beside each row, so the panel answers "what is set" without opening anything.
  const bases = useQuery(agentKnowledgeBasesQueryOptions(agentId));
  const memories = useQuery({
    ...hermesMemoriesQueryOptions(agentId),
    enabled: hermes,
  });
  const routines = useQuery(routinesQueryOptions());

  if (agent.isPending) return <ProfileSkeleton />;
  if (agent.error || !agent.data) {
    return (
      <p className="p-5 text-sm text-destructive" role="alert">
        {t("Couldn't load this agent.")}
      </p>
    );
  }

  const profile = agent.data;
  const apps = plugins.data ? connectorNames(plugins.data) : [];
  const skills = plugins.data?.skills ?? [];
  const rules = approvals.data
    ? approvals.data.rules.filter(
        (rule) => rule.botId !== "*" && ruleCoversBot(rule.botId, agentId),
      ).length
    : undefined;

  return (
    <div className="flex w-full flex-col gap-5 p-5">
      <header className="flex flex-col items-center gap-3 text-center">
        <AbstractAvatar
          imageUrl={profile.avatarImageUrl}
          name={profile.name}
          seed={profile.avatarSeed}
          size={64}
        />
        <AppearanceButton agent={profile} />
        <div className="flex w-full flex-col items-center gap-0.5">
          {profile.canManage ? (
            <EditableIdentity key={profile.id} profile={profile} />
          ) : (
            <>
              <h1 className="w-full text-balance text-xl font-semibold leading-tight tracking-tight">
                {profile.name}
              </h1>
              {profile.title && (
                <p className="w-full text-balance text-sm text-muted-foreground">
                  {profile.title}
                </p>
              )}
            </>
          )}
        </div>
        <div className="flex flex-wrap justify-center gap-1.5">
          <Tag>
            {profile.visibility === "private" ? t("Private") : t("Public")}
          </Tag>
          {profile.systemOwned ? <Tag>{t("System owned")}</Tag> : null}
        </div>
      </header>

      {!profile.canManage && profile.roleDescription ? (
        <Section title={t("What it does")}>
          <p className="text-sm whitespace-pre-wrap text-pretty">
            {profile.roleDescription}
          </p>
        </Section>
      ) : null}

      <Section title={t("Brain")}>
        <AgentModelRow profile={profile} channelId={channelId} />
        <BackupModelsRow profile={profile} />
      </Section>

      <Section card title={t("Knows")}>
        <Row
          agentId={agentId}
          label={t("Instructions")}
          onOpen={onOpen}
          panel="setup"
          to="/bots/$agentId/setup"
          value={instructionsSummary(
            profile.instructions ?? profile.roleDescription,
          )}
        />
        {memory ? (
          <Row
            agentId={agentId}
            label={t("Memory sources")}
            to="/bots/$agentId/memory"
            value={
              sources.data && research.data
                ? memorySummary(
                    sources.data.filter((source) => source.agentId === agentId)
                      .length,
                    research.data.some(
                      (setting) =>
                        setting.agentId === agentId && setting.enabled,
                    ),
                  )
                : ""
            }
          />
        ) : null}
        <Row
          agentId={agentId}
          label={t("Knowledge")}
          onOpen={onOpen}
          panel="knowledge"
          to="/bots/$agentId/knowledge"
          value={
            bases.data
              ? countLabel(bases.data.length, "base", "bases", "None")
              : ""
          }
        />
        {memory ? (
          <Row
            agentId={agentId}
            href="/knowledge/memory"
            label={t("Memories")}
            onOpen={hermes ? onOpen : undefined}
            panel={hermes ? "memories" : undefined}
            value={
              hermes && memories.data ? savedSummary(memories.data.length) : ""
            }
          />
        ) : null}
        <Row
          agentId={agentId}
          label={t("Skills and access")}
          onOpen={onOpen}
          panel="access"
          to="/bots/$agentId/access"
          value={plugins.data ? accessSummary(skills.length, apps.length) : ""}
        />
      </Section>

      <Section card title={t("Does")}>
        <Row
          agentId={agentId}
          label={t("Routines")}
          onOpen={onOpen}
          panel="routines"
          to="/bots/$agentId/routines"
          value={
            routines.data
              ? countLabel(
                  routines.data.routines.filter(
                    (row) => row.agentId === agentId,
                  ).length,
                  "routine",
                  "routines",
                  "None",
                )
              : ""
          }
        />
        <Row
          agentId={agentId}
          label={t("Usage")}
          href="/settings/usage"
          value=""
        />
        <Row
          agentId={agentId}
          label={t("Share")}
          to="/bots/$agentId/sharing"
          value=""
        />
      </Section>

      {personal ? null : (
        <Section card title={t("Rules")}>
          <Row
            agentId={agentId}
            label={t("Approval rules")}
            onOpen={onOpen}
            panel="approvals"
            to="/bots/$agentId/approvals"
            value={
              rules === undefined
                ? ""
                : countLabel(rules, "rule", "rules", "No rules")
            }
          />
        </Section>
      )}
    </div>
  );
}

/** The panel's row, exported for the layout regression test (#209). */
export { Row as AgentPanelRow };
