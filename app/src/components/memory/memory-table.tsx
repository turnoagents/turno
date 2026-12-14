import {
  IconBrain,
  IconMessage,
  IconPlug,
  IconSearch,
  IconTrash,
  IconUser,
  IconUsers,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import {
  KnowledgeRailHeading,
  KnowledgeRailRow,
  KnowledgeShell,
} from "@/components/knowledge/knowledge-shell";
import { useMemoryAgentChoice } from "@/components/memory/agent-picker";
import { EditMemoryDialog, RememberFact } from "@/components/memory/memories";
import { MemoryChanges } from "@/components/memory/memory-changes";
import { MemorySources as AppMemorySources } from "@/components/memory/sources";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { useIsMobile } from "@/hooks/use-mobile";
import i18n from "@/i18n";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { appConfig } from "@/lib/generated/application-config";
import { markFor } from "@/lib/marks";
import {
  deleteMemoryMutationOptions,
  type MemoryRecord,
  memoriesQueryOptions,
  memoryChangesQueryOptions,
  memoryText,
  updateMemoryMutationOptions,
} from "@/lib/memory";
import { shortWhen } from "@/lib/short-when";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/** Whose memories the list shows: the person's own, every agent's, or one agent's. */
type Who = "mine" | "all" | { agent: string };
type Show = "all" | "review" | "off" | "changes";

const PAGE_SIZE = 50;

const isMine = (memory: MemoryRecord) => memory.formedBy !== "bot";

function shows(memory: MemoryRecord, show: Show) {
  if (show === "review") return memory.reviewState === "unreviewed";
  if (show === "off") return !memory.enabled;
  return true;
}

function belongs(memory: MemoryRecord, who: Who) {
  if (who === "all") return true;
  if (who === "mine") return isMine(memory);
  return memory.formedByAgentId === who.agent;
}

/** The Figma's Atualizada column; shared with the documents table. */
export const memoryWhen = shortWhen;

/** Where a memory came from, as a word: the app, a conversation, the person, an import. */
function sourceOf(memory: MemoryRecord): { label: string; mark: ReactNode } {
  if (memory.formedBy !== "bot") {
    const imported = memory.formedBy === "import";
    return {
      label: imported ? i18n.t("Imported") : i18n.t("You"),
      mark: <IconUser aria-hidden="true" className="size-3.5" />,
    };
  }
  const app = memory.sourceApp ?? "";
  if (
    !app ||
    app === "conversation" ||
    app === "This conversation" ||
    /^openbot$/i.test(app)
  ) {
    return {
      label: /^openbot$/i.test(app)
        ? appConfig.brand.productName
        : i18n.t("Conversation"),
      mark: <IconMessage aria-hidden="true" className="size-3.5" />,
    };
  }
  const uri = markFor(app.toLowerCase().replace(/\s+/g, "-"));
  return {
    label: app,
    mark: uri ? (
      <img alt="" className="size-3.5" src={uri} />
    ) : (
      <IconPlug aria-hidden="true" className="size-3.5" />
    ),
  };
}

function ReviewTag() {
  const { t } = useTranslation();
  return (
    <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-[#fdf3e2] px-2 font-medium text-[#9a5b00] text-[11px] dark:bg-[#3a2a12] dark:text-[#f2c27a]">
      {t("To review")}
    </span>
  );
}

function FormedBy({
  agent,
  memory,
}: {
  agent?: AgentProfile;
  memory: MemoryRecord;
}) {
  const { t } = useTranslation();
  if (memory.formedBy === "bot" && agent)
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <AgentFace
          imageUrl={agent.avatarImageUrl}
          name={agent.name}
          seed={agent.avatarSeed ?? agent.id}
          size={16}
        />
        <span className="truncate">{agent.name}</span>
      </span>
    );
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <IconUser aria-hidden="true" className="size-4 text-(--text-muted)" />
      <span className="truncate">
        {memory.formedBy === "bot" ? t("your agent") : t("You")}
      </span>
    </span>
  );
}

/**
 * Knowledge › Memórias (Figma 188:328357 and 188:329675): whose memories in the rail, the facts as
 * a table with who formed each one and where from, and the one that is open in a column on the
 * right with its review, its switch and Forget.
 */
export function MemoryTablePage({
  after,
  initialMemoryId,
  initialQuery,
  onClearInitialMemory,
}: {
  after?: ReactNode;
  initialMemoryId?: string;
  initialQuery?: string;
  onClearInitialMemory?: () => void;
}) {
  const { t } = useTranslation();
  const memories = useQuery(memoriesQueryOptions());
  const agentsQuery = useQuery(agentListQueryOptions());
  const agents = agentsQuery.data ?? [];
  const [storedAgent, chooseAgent] = useMemoryAgentChoice();
  const [whoLocal, setWhoLocal] = useState<"mine" | "all" | null>(
    initialMemoryId ? "all" : null,
  );
  const [show, setShow] = useState<Show>("all");
  const [search, setSearch] = useState(initialQuery ?? "");
  const [openId, setOpenId] = useState<string | null>(initialMemoryId ?? null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const phone = useIsMobile();
  const all = memories.data ?? [];
  const changesQuery = useQuery(memoryChangesQueryOptions());

  const perAgent = useMemo(() => {
    const next = new Map<string, number>();
    for (const memory of all)
      if (memory.formedByAgentId)
        next.set(
          memory.formedByAgentId,
          (next.get(memory.formedByAgentId) ?? 0) + 1,
        );
    return next;
  }, [all]);
  const railAgents = agents
    .filter((agent) => (perAgent.get(agent.id) ?? 0) > 0)
    .sort((a, b) => (perAgent.get(b.id) ?? 0) - (perAgent.get(a.id) ?? 0));
  const who: Who =
    whoLocal ??
    (storedAgent && railAgents.some((agent) => agent.id === storedAgent)
      ? { agent: storedAgent }
      : "all");
  const pick = (next: Who) => {
    setOpenId(null);
    if (typeof next === "string") {
      setWhoLocal(next);
      chooseAgent(null);
    } else {
      setWhoLocal(null);
      chooseAgent(next.agent);
    }
  };
  const whoKey = typeof who === "string" ? who : who.agent;
  useEffect(() => {
    if (initialQuery !== undefined) {
      setSearch(initialQuery);
    }
  }, [initialQuery]);
  useEffect(() => {
    if (initialMemoryId) {
      setWhoLocal("all");
      setShow("all");
      setOpenId(initialMemoryId);
    }
  }, [initialMemoryId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new list starts on its first page.
  useEffect(() => setLimit(PAGE_SIZE), [whoKey, show, search]);

  const scoped = all.filter((memory) => belongs(memory, who));
  const query = search.trim().toLocaleLowerCase();
  const listed = scoped.filter(
    (memory) =>
      shows(memory, show) &&
      (!query || memory.content.toLocaleLowerCase().includes(query)),
  );
  const visible = listed.slice(0, limit);
  // What the nightly tidy-up did, for the same people as the list (#251). Yours has none: only
  // agents tidy up, and only their own memories.
  const changes = (changesQuery.data ?? []).filter(
    (change) =>
      who !== "mine" &&
      (who === "all" || change.agentId === who.agent) &&
      (!query ||
        [
          change.mergedContent,
          change.originalContent,
          change.incomingContent,
        ].some((content) => content.toLocaleLowerCase().includes(query))),
  );
  const showingChanges = show === "changes";
  const agentOf = (memory: MemoryRecord) =>
    agents.find((agent) => agent.id === memory.formedByAgentId);
  const open = openId ? all.find((memory) => memory.id === openId) : undefined;
  const scopeName =
    who === "all"
      ? t("All agents")
      : who === "mine"
        ? t("Yours", { context: "memories" })
        : (agents.find((agent) => agent.id === who.agent)?.name ?? "");
  const reviewCount = scoped.filter((memory) => shows(memory, "review")).length;
  const offCount = scoped.filter((memory) => shows(memory, "off")).length;

  const rail = (
    <nav aria-label={t("Whose memories")} className="flex flex-col gap-0.5">
      <KnowledgeRailRow
        active={who === "mine"}
        count={all.filter(isMine).length}
        icon={<IconUser aria-hidden="true" />}
        label={t("Yours", { context: "memories" })}
        onClick={() => pick("mine")}
        testId="memory-scope-mine"
      />
      <KnowledgeRailRow
        active={who === "all"}
        count={all.length}
        icon={<IconUsers aria-hidden="true" />}
        label={t("All agents")}
        onClick={() => pick("all")}
        testId="memory-scope-all"
      />
      {railAgents.length > 0 ? (
        <>
          <KnowledgeRailHeading>{t("By agent")}</KnowledgeRailHeading>
          {railAgents.map((agent) => (
            <KnowledgeRailRow
              active={typeof who !== "string" && who.agent === agent.id}
              count={perAgent.get(agent.id) ?? 0}
              icon={
                <AgentFace
                  imageUrl={agent.avatarImageUrl}
                  name={agent.name}
                  seed={agent.avatarSeed ?? agent.id}
                  size={16}
                />
              }
              key={agent.id}
              label={agent.name}
              onClick={() => pick({ agent: agent.id })}
              testId={`memory-scope-${agent.id}`}
            />
          ))}
        </>
      ) : null}
    </nav>
  );

  const filters =
    all.length > 0 ? (
      <SegmentedControl
        aria-label={t("Show memories")}
        className="shrink-0"
        onValueChange={(next) => {
          // The open memory belongs to the list it was opened from.
          if (next === "changes") setOpenId(null);
          setShow(next);
        }}
        options={[
          {
            id: "all",
            label: t("All", { context: "memories" }),
            count: scoped.length,
          },
          { id: "review", label: t("To review"), count: reviewCount },
          {
            id: "off",
            label: t("Turned off", { context: "memories" }),
            count: offCount,
          },
          {
            id: "changes",
            label: t("What changed"),
            count: changes.length,
          },
        ]}
        value={show}
      />
    ) : null;

  return (
    <KnowledgeShell
      action={
        <div className="flex items-center gap-2">
          <Button
            aria-label={t("App sources")}
            onClick={() => setSourcesOpen(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            <IconPlug aria-hidden="true" />
            <span className={cn(open ? "hidden" : "max-sm:hidden")}>
              {t("App sources")}
            </span>
          </Button>
          <RememberFact variant="default" />
          <Sheet onOpenChange={setSourcesOpen} open={sourcesOpen}>
            <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
              <SheetHeader>
                <SheetTitle>{t("App sources")}</SheetTitle>
                <SheetDescription>
                  {t(
                    "Connected apps your agents read facts from. Each fact they keep shows up here as a memory.",
                  )}
                </SheetDescription>
              </SheetHeader>
              <div className="px-4 pb-6">
                <AppMemorySources />
              </div>
            </SheetContent>
          </Sheet>
        </div>
      }
      detail={
        open ? (
          <MemoryDetail
            agent={agentOf(open)}
            key={open.id}
            memory={open}
            onForgotten={() => {
              setOpenId(null);
              onClearInitialMemory?.();
            }}
          />
        ) : undefined
      }
      detailTitle={t("Memory")}
      onCloseDetail={() => {
        setOpenId(null);
        onClearInitialMemory?.();
      }}
      rail={rail}
      section="memory"
      toolbar={
        <div className="flex min-w-0 items-center gap-3">
          <InputGroup className="h-8 w-56 shrink-0 border-border bg-card shadow-none max-md:w-44">
            <InputGroupAddon>
              <IconSearch aria-hidden="true" className="size-4" />
            </InputGroupAddon>
            <InputGroupInput
              aria-label={t("Search memories")}
              className="text-ellipsis"
              data-testid="memory-search"
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("Search memories")}
              value={search}
            />
          </InputGroup>
          {phone ? null : filters}
        </div>
      }
    >
      {/* On a phone the filters have the list's whole width, under the bar (Figma 188:350810). */}
      {phone && filters ? (
        <div className="-mx-4 mb-2 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {filters}
        </div>
      ) : null}
      <div className="flex h-9 items-center justify-between gap-3">
        <h2 className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-semibold text-(--text-strong) text-[13.5px]">
            {showingChanges ? t("What changed") : scopeName}
          </span>
          <span className="shrink-0 text-(--text-muted) text-[12.5px] tabular-nums">
            {showingChanges && changes.length === 0
              ? null
              : showingChanges
                ? changes.length === 1
                  ? t("1 change")
                  : t("{{count}} changes", { count: changes.length })
                : scoped.length === 1
                  ? t("1 memory")
                  : t("{{count}} memories", { count: scoped.length })}
          </span>
        </h2>
        <span className="hidden truncate text-(--text-muted) text-xs lg:block">
          {showingChanges
            ? t("Agents tidy up memories overnight. Nothing is deleted.")
            : t("Agents use only the memories that are on.")}
        </span>
      </div>
      {showingChanges ? (
        <p className="pb-1 text-(--text-muted) text-[12.5px] leading-[18px] lg:hidden">
          {t("Agents tidy up memories overnight. Nothing is deleted.")}
        </p>
      ) : null}
      {memories.isPending ? null : memories.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {memories.error.message}
        </p>
      ) : all.length === 0 ? (
        <div className="flex flex-col items-center px-6 pt-20 text-center">
          <span className="grid size-10 place-items-center rounded-full bg-(--bg-muted) text-(--text-muted)">
            <IconBrain aria-hidden="true" className="size-5" />
          </span>
          <p className="mt-3 font-semibold text-(--text-strong) text-sm">
            {t("No memories yet")}
          </p>
          <p className="mt-1 text-(--text-muted) text-[13px]">
            {t("Add a memory to get started.")}
          </p>
          <div className="mt-4">
            <RememberFact variant="outline" />
          </div>
        </div>
      ) : showingChanges ? (
        changesQuery.isPending ? null : changesQuery.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {changesQuery.error.message}
          </p>
        ) : (
          <MemoryChanges agents={agents} changes={changes} />
        )
      ) : listed.length === 0 ? (
        <p
          className="mt-8 text-center text-(--text-muted) text-sm"
          role="status"
        >
          {query
            ? t("No memory matches “{{search}}”.", { search: search.trim() })
            : show === "review"
              ? t("Nothing to review here.")
              : show === "off"
                ? t("No memory is turned off here.")
                : t("No memory was formed by this agent.")}
        </p>
      ) : (
        <>
          <MemoryRows
            agentOf={agentOf}
            compact={Boolean(open)}
            memories={visible}
            onOpen={setOpenId}
            openId={openId}
          />
          {listed.length > limit ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <span className="text-(--text-muted) text-xs">
                {t("Showing {{shown}} of {{total}}", {
                  shown: visible.length,
                  total: listed.length,
                })}
              </span>
              <Button
                data-testid="memory-load-more"
                onClick={() => setLimit((current) => current + PAGE_SIZE)}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("Load more")}
              </Button>
            </div>
          ) : null}
        </>
      )}
      {after}
    </KnowledgeShell>
  );
}

/** The table on a computer, a two-line list on a phone (Figma 188:350810). */
function MemoryRows({
  agentOf,
  compact,
  memories,
  onOpen,
  openId,
}: {
  agentOf: (memory: MemoryRecord) => AgentProfile | undefined;
  /** With the column open the table keeps Memória, Quem formou and Usar (Figma 188:329675). */
  compact: boolean;
  memories: readonly MemoryRecord[];
  onOpen: (id: string) => void;
  openId: string | null;
}) {
  const { t } = useTranslation();
  const head = "h-8 px-1.5 text-left font-normal text-(--text-muted) text-xs";
  return (
    <>
      <table
        aria-label={t("Memories")}
        className="hidden w-full table-fixed border-collapse md:table"
      >
        <colgroup>
          <col />
          <col className={compact ? "w-[120px]" : "w-[130px]"} />
          {compact ? null : <col className="w-[150px]" />}
          {compact ? null : <col className="w-[110px]" />}
          <col className="w-[52px]" />
        </colgroup>
        <thead>
          <tr className="border-border border-b">
            <th className={head} scope="col">
              {t("Memory")}
            </th>
            <th className={head} scope="col">
              {t("Formed by")}
            </th>
            {compact ? null : (
              <th className={head} scope="col">
                {t("From", { context: "memory" })}
              </th>
            )}
            {compact ? null : (
              <th className={head} scope="col">
                {t("Updated", { context: "memory" })}
              </th>
            )}
            <th className={head} scope="col">
              {t("Use")}
            </th>
          </tr>
        </thead>
        <tbody>
          {memories.map((memory) => (
            <MemoryTableRow
              agent={agentOf(memory)}
              compact={compact}
              key={memory.id}
              memory={memory}
              onOpen={() => onOpen(memory.id)}
              selected={memory.id === openId}
            />
          ))}
        </tbody>
      </table>
      <ul aria-label={t("Memories")} className="md:hidden">
        {memories.map((memory) => (
          <MemoryPhoneItem
            agent={agentOf(memory)}
            key={memory.id}
            memory={memory}
            onOpen={() => onOpen(memory.id)}
          />
        ))}
      </ul>
    </>
  );
}

/** The switch a row carries; a memory Intelligence holds cannot be paused here. */
function MemorySwitch({ memory }: { memory: MemoryRecord }) {
  const { t } = useTranslation();
  const save = useMutation(updateMemoryMutationOptions(queryClient));
  if (memory.formedBy === "intelligence")
    return <span className="text-(--text-muted) text-xs">—</span>;
  return (
    <Switch
      aria-label={t("Use this memory: {{memory}}", {
        memory: memory.content.slice(0, 60),
      })}
      checked={memory.enabled}
      disabled={save.isPending}
      onCheckedChange={(enabled) =>
        save.mutate({ id: memory.id, input: { enabled } })
      }
    />
  );
}

function MemoryTableRow({
  agent,
  compact,
  memory,
  onOpen,
  selected,
}: {
  agent?: AgentProfile;
  compact: boolean;
  memory: MemoryRecord;
  onOpen: () => void;
  selected: boolean;
}) {
  const source = sourceOf(memory);
  const cell = "h-[30px] px-1.5 py-0 align-middle";
  return (
    <tr
      className={cn(
        "border-border border-b transition-colors hover:bg-(--bg-hover)",
        selected && "bg-(--bg-selected) hover:bg-(--bg-selected)",
      )}
      data-testid="memory-row"
    >
      <td className={cell}>
        <span className="flex min-w-0 items-center gap-2">
          <button
            className={cn(
              "min-w-0 truncate text-left text-[13px] outline-none focus-visible:underline",
              memory.enabled ? "text-(--text-strong)" : "text-(--text-muted)",
            )}
            onClick={onOpen}
            type="button"
          >
            {memoryText(memory.content)}
          </button>
          {memory.reviewState === "unreviewed" ? <ReviewTag /> : null}
        </span>
      </td>
      <td className={cn(cell, "text-[12.5px] text-(--text-default)")}>
        <FormedBy agent={agent} memory={memory} />
      </td>
      {compact ? null : (
        <td className={cn(cell, "text-[12.5px] text-(--text-default)")}>
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 text-(--text-muted)">{source.mark}</span>
            <span className="truncate">{source.label}</span>
          </span>
        </td>
      )}
      {compact ? null : (
        <td
          className={cn(
            cell,
            "truncate text-(--text-muted) text-[12.5px] tabular-nums",
          )}
        >
          {memoryWhen(memory.updatedAt)}
        </td>
      )}
      <td className={cell}>
        <span className="flex items-center">
          <MemorySwitch memory={memory} />
        </span>
      </td>
    </tr>
  );
}

/** Phone: the fact on top, who · where · when under it, the switch at the right. */
function MemoryPhoneItem({
  agent,
  memory,
  onOpen,
}: {
  agent?: AgentProfile;
  memory: MemoryRecord;
  onOpen: () => void;
}) {
  const source = sourceOf(memory);
  return (
    <li className="flex items-center gap-3 border-border border-b py-3">
      <button
        className="min-w-0 flex-1 text-left outline-none"
        onClick={onOpen}
        type="button"
      >
        <span
          className={cn(
            "line-clamp-2 text-[14px] leading-5",
            memory.enabled ? "text-(--text-strong)" : "text-(--text-muted)",
          )}
        >
          {memoryText(memory.content)}
        </span>
        <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-(--text-muted) text-xs">
          <FormedBy agent={agent} memory={memory} />
          <span aria-hidden="true">·</span>
          <span>{source.label}</span>
          <span aria-hidden="true">·</span>
          <span>{memoryWhen(memory.updatedAt)}</span>
          {memory.reviewState === "unreviewed" ? <ReviewTag /> : null}
        </span>
      </button>
      <MemorySwitch memory={memory} />
    </li>
  );
}

/** The open memory (Figma 188:329675): review, the words, where it came from, the switch, Forget. */
function MemoryDetail({
  agent,
  memory,
  onForgotten,
}: {
  agent?: AgentProfile;
  memory: MemoryRecord;
  onForgotten: () => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const save = useMutation(updateMemoryMutationOptions(queryClient));
  const forget = useMutation(deleteMemoryMutationOptions(queryClient));
  const source = sourceOf(memory);
  const review = memory.reviewState === "unreviewed";
  const held = memory.formedBy === "intelligence";
  return (
    <div className="flex flex-col gap-5" data-testid="memory-detail">
      <div className="flex items-center justify-between gap-2">
        <span>{review ? <ReviewTag /> : null}</span>
        <div className="flex items-center gap-2">
          <Button
            onClick={() => {
              save.reset();
              setEditing(true);
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("Edit")}
          </Button>
          {review && !held ? (
            <Button
              disabled={save.isPending}
              onClick={() =>
                save.mutate({
                  id: memory.id,
                  input: { reviewState: "confirmed" },
                })
              }
              size="sm"
              type="button"
            >
              {t("Confirm")}
            </Button>
          ) : null}
        </div>
      </div>
      <p className="whitespace-pre-wrap rounded-lg bg-(--bg-muted) px-3 py-3 text-(--text-strong) text-[14px] leading-6">
        {memoryText(memory.content)}
      </p>
      <dl className="grid grid-cols-[100px_minmax(0,1fr)] gap-x-3 gap-y-3 text-[12.5px]">
        <dt className="text-(--text-muted)">{t("Formed by")}</dt>
        <dd className="min-w-0 text-(--text-default)">
          <FormedBy agent={agent} memory={memory} />
        </dd>
        <dt className="text-(--text-muted)">
          {t("From", { context: "memory" })}
        </dt>
        <dd className="flex min-w-0 items-center gap-1.5 text-(--text-default)">
          <span className="shrink-0 text-(--text-muted)">{source.mark}</span>
          {memory.sourceLink ? (
            <a
              className="truncate underline underline-offset-2"
              href={memory.sourceLink}
              rel="noreferrer"
              target="_blank"
            >
              {source.label}
            </a>
          ) : (
            <span className="truncate">{source.label}</span>
          )}
        </dd>
        {memory.observedAt ? (
          <>
            <dt className="text-(--text-muted)">{t("Observed")}</dt>
            <dd className="text-(--text-default)">
              {memoryWhen(memory.observedAt)}
            </dd>
          </>
        ) : null}
      </dl>
      {held ? (
        <p className="text-(--text-muted) text-xs">
          {t("Kept in the back end")}
        </p>
      ) : (
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-medium text-(--text-strong) text-[12.5px]">
              {t("Use in conversations")}
            </p>
            <p className="mt-0.5 text-(--text-muted) text-xs leading-4">
              {t("Agents use this memory when it helps in the conversation.")}
            </p>
          </div>
          <Switch
            aria-label={t("Use in conversations")}
            checked={memory.enabled}
            disabled={save.isPending}
            onCheckedChange={(enabled) =>
              save.mutate({ id: memory.id, input: { enabled } })
            }
          />
        </div>
      )}
      <div>
        <button
          className="inline-flex items-center gap-1.5 text-(--text-danger) text-[12.5px] outline-none hover:underline focus-visible:underline disabled:opacity-50"
          disabled={forget.isPending}
          onClick={() =>
            forget.mutate(memory.id, { onSuccess: () => onForgotten() })
          }
          type="button"
        >
          <IconTrash aria-hidden="true" className="size-3.5" />
          {t("Forget this memory")}
        </button>
      </div>
      {!editing && (save.error || forget.error) ? (
        <p className="text-destructive text-sm" role="alert">
          {save.error?.message || forget.error?.message}
        </p>
      ) : null}
      {editing ? (
        <EditMemoryDialog
          error={save.error?.message ?? null}
          memory={memory}
          onClose={() => setEditing(false)}
          onSave={(content) =>
            save.mutate(
              { id: memory.id, input: { content } },
              { onSuccess: () => setEditing(false) },
            )
          }
          saving={save.isPending}
        />
      ) : null}
    </div>
  );
}
