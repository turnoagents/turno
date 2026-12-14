import {
  IconAlertTriangle,
  IconArrowRight,
  IconBox,
  IconBrain,
  IconChevronDown,
  IconChevronRight,
  IconCircleCheck,
  IconFileImport,
  IconLock,
  IconMessage,
  IconMessages,
  IconRepeat,
  IconUsers,
} from "@tabler/icons-react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import type * as React from "react";
import { Fragment, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import hermesLogo from "@/assets/hermes-logo.png";
import openbotAppLogo from "@/assets/openbot-app-logo.png";
import { VendorMark } from "@/components/plugins/vendor-mark";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { SettingsPage } from "@/components/settings/settings-page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { applyImport, mockMode, previewImport } from "@/lib/imports/queries";
import type {
  ExcludedConversation,
  ImportCounts,
  ImportPreview,
  ImportReport,
  ImportSource,
  ImportSourceRef,
  ImportWarning,
} from "@/lib/imports/types";
import { queryClient } from "@/query-client";

/** The counts the summary draws, in the order the screen reads them. */
const KINDS: Array<{
  key: keyof ImportCounts;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: "agents", label: "Agents", icon: IconUsers },
  { key: "skills", label: "Skills", icon: IconBox },
  { key: "routines", label: "Routines", icon: IconRepeat },
  { key: "memories", label: "Memories", icon: IconBrain },
  { key: "conversations", label: "Conversations", icon: IconMessages },
  { key: "messages", label: "Messages", icon: IconMessage },
];

/** What the screen says when the route refuses with a stable code. */
const ERROR_SENTENCE: Record<string, string> = {
  "import.unavailable": "The import service isn't available in this build.",
  "import.invalid_source": "That bundle code isn't one this server prepared.",
  "import.source_unavailable":
    "The staged bundle isn't available on this server. Check the code and try again.",
  "import.forbidden": "Only an administrator can import into this workspace.",
  "import.nothing_to_import": "This source has nothing that can be imported.",
  "import.in_progress":
    "Another import of yours is already running. Wait for it to finish.",
  "import.partial":
    "The import stopped partway. What arrived is saved; importing again continues without duplicating.",
  "import.unrecognized": "The file isn't one this Turno can read.",
};

/** The reason the server gives for a conversation staying out, translated by its code. */
const EXCLUSION_REASON: Record<string, string> = {
  outside_window: "Outside the 90-day window.",
  history_off: "History is turned off.",
  no_agent: "The conversation's agent isn't in the package.",
  group: "Group conversations are imported per agent.",
};

/** The sentence a model warning says, translated by its code. */
const WARNING_TEXT: Record<string, string> = {
  model_not_in_catalog:
    "The model isn't available here; the agent uses the default.",
  backup_model_not_in_catalog:
    "The backup model isn't available here; choose another.",
};

/** The provider a warning's model belongs to, for its official mark. */
function warningProvider(warning: ImportWarning): {
  id: string;
  name: string;
} | null {
  const model = warning.label.toLowerCase();
  if (model.includes("claude") || model.includes("anthropic"))
    return { id: "anthropic", name: "Anthropic" };
  if (model.includes("gpt") || model.includes("openai"))
    return { id: "openai", name: "OpenAI" };
  if (model.includes("gemini")) return { id: "gemini", name: "Gemini" };
  if (model.includes("deepseek") || model.includes("commandcode"))
    return { id: "commandcode", name: "CommandCode" };
  return null;
}

/** The agent a warning came from, from the plan's stable key (`<agent>:model`). */
function warningAgent(warning: ImportWarning): string {
  const key = warning.key.split(":")[0] ?? warning.label;
  return key
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function errorSentence(error: unknown, t: TFunction): string {
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code: unknown }).code)
      : "";
  return t(ERROR_SENTENCE[code] ?? "Couldn't read the source. Try again.");
}

/**
 * Settings › Import: the one page where a person brings what they built elsewhere.
 *
 * The first source is OpenBot, which is the migration this milestone exists for; the other sources
 * keep their row with "coming soon" until their readers land. The flow is choose the source, enter
 * the bundle code the preparation script printed, read the summary, then import — nothing is
 * written before the person confirms.
 */
export function ImportScreen() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <SettingsPage
      description={t(
        "Bring agents, skills, routines and memories from another app. Keys and passwords never come along.",
      )}
      title={t("Import")}
    >
      <PageSection
        description={t(
          "Choose where to bring from. The first source is ready.",
        )}
        title={t("Bring your agents")}
      >
        <PageRows>
          <Item
            className="w-full text-left"
            render={<button onClick={() => setOpen(true)} type="button" />}
            size="sm"
          >
            <ItemMedia className="size-8" variant="default">
              <img
                alt=""
                className="size-6 object-contain"
                src={openbotAppLogo}
              />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                <span data-source-app>OpenBot</span>
              </ItemTitle>
              <ItemDescription>
                {t("Agents, skills, routines and memories.")}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          </Item>
          <Separator />
          <Item size="sm">
            <ItemMedia className="bg-white" variant="icon">
              <img alt="" className="size-5 object-contain" src={hermesLogo} />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Hermes Agent</ItemTitle>
              <ItemDescription>
                {t("Agents, memories and skills from Hermes.")}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Badge tone="neutral">{t("Coming soon")}</Badge>
            </ItemActions>
          </Item>
        </PageRows>
      </PageSection>

      <PageSection
        description={t(
          "The plan lists exactly what arrives and what stays behind. The source app is never changed.",
        )}
        title={t("What never comes along")}
      >
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconLock />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t("Keys and passwords")}</ItemTitle>
              <ItemDescription>
                {t(
                  "They stay in the source app. You reconnect accounts after importing.",
                )}
              </ItemDescription>
            </ItemContent>
          </Item>
          <Separator />
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconUsers />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t("AI accounts")}</ItemTitle>
              <ItemDescription>
                {t(
                  "The accounts your agents use are listed so you can reconnect them.",
                )}
              </ItemDescription>
            </ItemContent>
          </Item>
          <Separator />
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconFileImport />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t("Vaults and .env files")}</ItemTitle>
              <ItemDescription>
                {t("Never read, never copied.")}
              </ItemDescription>
            </ItemContent>
          </Item>
        </PageRows>
      </PageSection>

      {open ? <ImportSheet onClose={() => setOpen(false)} /> : null}
    </SettingsPage>
  );
}

const SOURCE: ImportSource = {
  id: "openbot",
  name: "OpenBot",
  available: true,
};

function ImportSheet({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const [sourceId, setSourceId] = useState("");
  const [started, setStarted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [showExcluded, setShowExcluded] = useState(true);
  const mock = mockMode();
  const me = useQuery(currentUserQueryOptions()).data;
  const canImport = me?.role === "admin";
  const source: ImportSourceRef = { kind: "staged", id: sourceId.trim() };
  const apply = useMutation({
    mutationFn: () => applyImport(source, excluded),
    onSuccess: () => {
      /*
       * The staged bundle is gone once the apply has read it, so a preview after this point answers
       * 409. Refresh everything else, and never the preview: the report is the final state now.
       */
      void queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] !== "import-preview",
      });
    },
  });
  const preview = useInfiniteQuery({
    queryKey: ["import-preview", source.id, i18n.language, mock],
    queryFn: ({ pageParam }) => previewImport(source, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextAfter ?? undefined,
    enabled: started && source.id.length > 0 && apply.data === undefined,
    retry: false,
  });

  const pages = preview.data?.pages ?? [];
  const first = pages[0];
  const excludedRows = pages.flatMap((page) => page.excludedConversations);
  const excludedTotal = first?.excludedTotal ?? 0;

  useEffect(() => {
    if (!preview.data) return;
    setExcluded(
      preview.data.pages.flatMap((page) =>
        page.excludedConversations.map((conversation) => conversation.id),
      ),
    );
  }, [preview.data]);

  const report = apply.data;
  const applied = report?.applied === true;
  const nothing =
    first !== undefined &&
    Object.values(first.counts).every((count) => count === 0);

  return (
    <>
      <Sheet onOpenChange={(next) => !next && onClose()} open>
        <SheetContent
          className="w-full! gap-0 p-0! sm:max-w-[640px]!"
          side="right"
        >
          <SheetHeader className="border-b p-5">
            <div className="flex items-center gap-3">
              <img
                alt=""
                className="size-9 shrink-0 rounded-lg object-contain"
                src={openbotAppLogo}
              />
              <div className="flex min-w-0 flex-col gap-0.5">
                <SheetTitle>
                  {t("Bring from")} <span data-source-app>{SOURCE.name}</span>
                </SheetTitle>
                <SheetDescription>
                  {applied
                    ? t("Import finished")
                    : t(
                        "Review before importing. Nothing is created until you press Import.",
                      )}
                </SheetDescription>
              </div>
            </div>
          </SheetHeader>

          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {apply.isPending ? (
              <Applying />
            ) : applied && report ? (
              <Done
                excludedKept={excluded.length}
                report={report}
                warnings={first?.warnings ?? []}
              />
            ) : !started || !source.id ? (
              <SourceForm
                sourceId={sourceId}
                onChange={setSourceId}
                onStart={() => setStarted(true)}
              />
            ) : preview.isPending ? (
              <Loading />
            ) : preview.isError ? (
              <div className="flex flex-col items-start gap-3">
                <p className="text-destructive text-sm" role="alert">
                  {errorSentence(preview.error, t)}
                </p>
                <Button
                  onClick={() => void preview.refetch()}
                  size="sm"
                  variant="outline"
                >
                  {t("Try again")}
                </Button>
              </div>
            ) : nothing ? (
              <PageEmpty icon={IconFileImport} title={t("Nothing to import")}>
                {t(
                  "This source has no agents, skills, routines or memories to bring.",
                )}
              </PageEmpty>
            ) : first ? (
              <Preview
                excluded={excluded}
                excludedRows={excludedRows}
                excludedTotal={excludedTotal}
                hasNextPage={preview.hasNextPage}
                loadingMore={preview.isFetchingNextPage}
                onLoadMore={() => void preview.fetchNextPage()}
                onToggleExcluded={() => setShowExcluded((value) => !value)}
                onToggleExclusion={(id) =>
                  setExcluded((current) =>
                    current.includes(id)
                      ? current.filter((item) => item !== id)
                      : [...current, id],
                  )
                }
                preview={first}
                showExcluded={showExcluded}
              />
            ) : null}
          </div>

          <SheetFooter className="border-t p-4">
            {applied && report ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button onClick={onClose} variant="outline">
                  {t("Close")}
                </Button>
                <Button render={(props) => <Link {...props} to="/bots" />}>
                  {t("View my agents")}
                  <IconArrowRight />
                </Button>
              </div>
            ) : apply.isPending ? null : !started || !source.id ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button onClick={onClose} variant="outline">
                  {t("Cancel")}
                </Button>
                <Button
                  disabled={source.id.length === 0}
                  form="import-bundle-form"
                  type="submit"
                >
                  {t("Simulate")}
                </Button>
              </div>
            ) : (
              <>
                {apply.isError ? (
                  <p className="text-destructive text-xs" role="alert">
                    {errorSentence(apply.error, t)}
                  </p>
                ) : null}
                {!canImport && me ? (
                  <p className="text-muted-foreground text-xs">
                    {t("Only an administrator can import into this workspace.")}
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-muted-foreground text-xs">
                    {t("Nothing has been created yet.")}
                  </p>
                  <div className="flex gap-2">
                    <Button onClick={onClose} variant="outline">
                      {t("Cancel")}
                    </Button>
                    <Button
                      disabled={
                        !canImport ||
                        !first ||
                        preview.isPending ||
                        preview.isError ||
                        nothing
                      }
                      onClick={() => setConfirming(true)}
                    >
                      {t("Import")}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </SheetFooter>
        </SheetContent>
      </Sheet>
      <Confirmation
        excluded={excluded.length}
        open={confirming}
        preview={first}
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          apply.mutate();
        }}
      />
    </>
  );
}

function SourceForm({
  sourceId,
  onChange,
  onStart,
}: {
  sourceId: string;
  onChange: (value: string) => void;
  onStart: () => void;
}) {
  const { t } = useTranslation();
  return (
    <form
      className="flex flex-col gap-3"
      id="import-bundle-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (sourceId.trim()) onStart();
      }}
    >
      <label className="font-medium text-sm" htmlFor="import-bundle-code">
        {t("Bundle code")}
      </label>
      <Input
        autoFocus
        id="import-bundle-code"
        onChange={(event) => onChange(event.target.value)}
        placeholder={t("For example, 7f3c9a12")}
        value={sourceId}
      />
      <p className="text-muted-foreground text-sm">
        {t("The preparation script prints this code.")}
      </p>
    </form>
  );
}

function Loading() {
  const { t } = useTranslation();
  return (
    <div aria-busy="true" className="flex flex-col gap-3">
      <Skeleton className="h-4 w-48" />
      <Skeleton className="h-14 w-full" />
      <Skeleton className="h-14 w-full" />
      <Skeleton className="h-14 w-full" />
      <p className="mt-1 text-muted-foreground text-sm">
        {t("Reading the source…")}
      </p>
    </div>
  );
}

function Applying() {
  const { t } = useTranslation();
  return (
    <div aria-busy="true" className="flex flex-col gap-3">
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-14 w-full" />
      <Skeleton className="h-14 w-full" />
      <p className="mt-1 text-muted-foreground text-sm">
        {t("You can close this window. The import continues.")}
      </p>
    </div>
  );
}

function Preview({
  preview,
  excludedRows,
  excluded,
  excludedTotal,
  showExcluded,
  hasNextPage,
  loadingMore,
  onToggleExcluded,
  onToggleExclusion,
  onLoadMore,
}: {
  preview: ImportPreview;
  excludedRows: ExcludedConversation[];
  excluded: string[];
  excludedTotal: number;
  showExcluded: boolean;
  hasNextPage: boolean;
  loadingMore: boolean;
  onToggleExcluded: () => void;
  onToggleExclusion: (id: string) => void;
  onLoadMore: () => void;
}) {
  const { t, i18n } = useTranslation();
  const since = preview.window.since
    ? new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" }).format(
        new Date(preview.window.since),
      )
    : null;
  return (
    <div className="flex flex-col gap-6">
      {preview.secretsRemoved > 0 ? (
        <div className="flex gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
          <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <p>
            {t(
              "Passwords or keys removed from message text: {{count}}. They don't come to Turno.",
              { count: preview.secretsRemoved },
            )}
          </p>
        </div>
      ) : null}

      <PageSection className="mt-0" title={t("What will arrive")}>
        <PageRows>
          {KINDS.map(({ key, label, icon: Icon }, index) => (
            <Fragment key={key}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <Icon />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t(label)}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <span className="font-medium text-sm tabular-nums">
                    {preview.counts[key]}
                  </span>
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      </PageSection>

      <p className="text-muted-foreground text-sm">
        {preview.window.days === 0
          ? t("History is turned off.")
          : since
            ? t("History: last {{days}} days, from {{date}}.", {
                days: preview.window.days,
                date: since,
              })
            : t("History: last {{days}} days.", {
                days: preview.window.days,
              })}
      </p>

      <Warnings warnings={preview.warnings} />

      {excludedTotal > 0 ? (
        <section>
          <button
            aria-expanded={showExcluded}
            className="flex w-full items-center justify-between gap-3 text-left"
            onClick={onToggleExcluded}
            type="button"
          >
            <span className="font-semibold text-base">
              {t("Left out ({{total}})", { total: excludedTotal })}
            </span>
            <IconChevronDown
              className={
                showExcluded
                  ? "size-4 rotate-180 text-muted-foreground transition-transform"
                  : "size-4 text-muted-foreground transition-transform"
              }
            />
          </button>
          <p className="mt-1 text-muted-foreground text-xs">
            {t("{{count}} conversations stay out.", {
              count: excluded.length,
            })}
          </p>
          {showExcluded ? (
            <>
              <div className="mt-2 flex flex-col rounded-lg border border-border bg-card dark:border-transparent">
                {excludedRows.map((conversation, index) => (
                  <Fragment key={conversation.id}>
                    {index > 0 ? <Separator /> : null}
                    <div className="flex items-start gap-3 px-4 py-3">
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="font-medium text-sm">
                          {conversation.title}
                        </span>
                        <span className="text-muted-foreground text-xs">
                          {conversation.agentName
                            ? t("{{agent}} · {{count}} messages", {
                                agent: conversation.agentName,
                                count: conversation.messages,
                              })
                            : t("{{count}} messages", {
                                count: conversation.messages,
                              })}
                        </span>
                        <span className="text-muted-foreground text-xs">
                          {t(
                            EXCLUSION_REASON[conversation.reason] ??
                              "Outside the 90-day window.",
                          )}
                        </span>
                      </span>
                      <span className="ml-auto flex shrink-0 items-center gap-2 text-muted-foreground text-xs">
                        {t("Include")}
                        <Checkbox
                          aria-label={t("Include {{title}}", {
                            title: conversation.title,
                          })}
                          checked={!excluded.includes(conversation.id)}
                          onCheckedChange={() =>
                            onToggleExclusion(conversation.id)
                          }
                        />
                      </span>
                    </div>
                  </Fragment>
                ))}
              </div>
              <div className="mt-2 flex items-center justify-between gap-2">
                <p className="text-muted-foreground text-xs">
                  {excludedTotal > excludedRows.length
                    ? t("Showing {{count}} of {{total}}.", {
                        count: excludedRows.length,
                        total: excludedTotal,
                      })
                    : null}
                </p>
                {hasNextPage ? (
                  <Button
                    disabled={loadingMore}
                    onClick={onLoadMore}
                    size="sm"
                    variant="outline"
                  >
                    {loadingMore ? t("Loading…") : t("Load more")}
                  </Button>
                ) : null}
              </div>
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function Warnings({
  warnings,
  done = false,
}: {
  warnings: ImportWarning[];
  done?: boolean;
}) {
  const { t } = useTranslation();
  if (warnings.length === 0) return null;
  return (
    <PageSection
      className="mt-0"
      description={t(
        "These models don't have an equivalent here; the agent uses the default until you choose one.",
      )}
      title={t("Review after importing")}
    >
      <PageRows>
        {warnings.map((warning, index) => {
          const provider = warningProvider(warning);
          return (
            <Fragment key={warning.key}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  {provider ? (
                    <VendorMark
                      className="size-5"
                      id={provider.id}
                      name={provider.name}
                    />
                  ) : (
                    <IconAlertTriangle />
                  )}
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{warningAgent(warning)}</ItemTitle>
                  <ItemDescription>
                    {t(WARNING_TEXT[warning.code] ?? warning.message)}
                  </ItemDescription>
                  <ItemDescription className="text-xs">
                    {t("Model: {{model}}", { model: warning.label })}
                  </ItemDescription>
                </ItemContent>
                {done ? (
                  <ItemActions>
                    <Button
                      render={(props) => <Link {...props} to="/bots" />}
                      size="sm"
                      variant="outline"
                    >
                      {t("Choose the model")}
                    </Button>
                  </ItemActions>
                ) : null}
              </Item>
            </Fragment>
          );
        })}
      </PageRows>
    </PageSection>
  );
}

function Done({
  report,
  excludedKept,
  warnings,
}: {
  report: ImportReport;
  excludedKept: number;
  warnings: ImportWarning[];
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start gap-3">
        <IconCircleCheck className="mt-0.5 size-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <div>
          <p className="font-medium">
            {report.updated === 0
              ? t("Import finished: {{created}} items created, none updated.", {
                  created: report.created,
                })
              : t(
                  "Import finished: {{created}} items created, {{updated}} updated.",
                  { created: report.created, updated: report.updated },
                )}
          </p>
          <p className="mt-1 text-muted-foreground text-sm">
            {t("{{count}} conversations were left out.", {
              count: excludedKept,
            })}
          </p>
        </div>
      </div>

      <PageSection className="mt-0" title={t("What arrived")}>
        <PageRows>
          {KINDS.map(({ key, label, icon: Icon }, index) => (
            <Fragment key={key}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <Icon />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t(label)}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Badge
                    aria-label={t("Arrived: {{count}}", {
                      count: report.counts[key],
                    })}
                    tone="positive"
                  >
                    {report.counts[key]}
                  </Badge>
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      </PageSection>

      <Warnings done warnings={warnings} />

      <PageSection
        className="mt-0"
        description={t(
          "Keys and passwords don't come along. Reconnect the accounts your agents use.",
        )}
        title={t("Reconnect these accounts")}
      >
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <VendorMark className="size-5" id="anthropic" name="Anthropic" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Anthropic</ItemTitle>
              <ItemDescription>{t("The Claude plan.")}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                render={(props) => <Link {...props} to="/settings/ai" />}
                size="sm"
                variant="outline"
              >
                {t("Reconnect")}
              </Button>
            </ItemActions>
          </Item>
          <Separator />
          <Item size="sm">
            <ItemMedia variant="icon">
              <VendorMark className="size-5" id="gmail-mcp" name="Gmail" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Gmail</ItemTitle>
              <ItemDescription>{t("The mail app.")}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                render={(props) => (
                  <Link {...props} to="/settings/connected-accounts" />
                )}
                size="sm"
                variant="outline"
              >
                {t("Connect")}
              </Button>
            </ItemActions>
          </Item>
        </PageRows>
      </PageSection>
    </div>
  );
}

function Confirmation({
  excluded,
  open,
  preview,
  onClose,
  onConfirm,
}: {
  excluded: number;
  open: boolean;
  preview: ImportPreview | undefined;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("Import from")} <span data-source-app>{SOURCE.name}</span>?
          </DialogTitle>
          <DialogDescription>
            {t(
              "The source's agents and items will be created or updated. Nothing is deleted, and importing again does not duplicate.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 text-muted-foreground text-sm">
          {t("{{agents}} agents and {{items}} items are ready to import.", {
            agents: preview?.counts.agents ?? 0,
            items:
              (preview?.counts.skills ?? 0) +
              (preview?.counts.routines ?? 0) +
              (preview?.counts.memories ?? 0),
          })}
          {excluded > 0
            ? ` ${t("The conversations you leave unchecked will not be imported.")}`
            : ""}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} variant="outline">
            {t("Cancel")}
          </Button>
          <Button onClick={onConfirm}>{t("Import")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
