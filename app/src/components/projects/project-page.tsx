import { describeCron } from "@openbot/shared/cron-words";
import {
  IconAdjustmentsHorizontal,
  IconAlertTriangle,
  IconCalendar,
  IconChevronRight,
  IconCircleCheck,
  IconCircleDashed,
  IconClock,
  IconDots,
  IconExternalLink,
  IconFileText,
  IconFolder,
  IconLayoutKanban,
  IconList,
  IconMessage,
  IconMessages,
  IconPlus,
  IconSearch,
  IconTrash,
  IconUserPlus,
  IconUsers,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { ProjectBoardsSection } from "@/components/boards/project-boards-section";
import { ChannelAvatar } from "@/components/channels/avatar";
import { initialsOf } from "@/components/frame/sidebar-nav";
import {
  PageCard,
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { parentLink } from "@/components/layout/parent-place";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { KeepHyphenated } from "@/components/ui/keep-hyphenated";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type BoardCard,
  CARD_STATUSES,
  type CardStatus,
  cardsQueryOptions,
} from "@/lib/board/cards";
import { boardListQueryOptions } from "@/lib/boards/queries";
import type { ChannelSummary } from "@/lib/channels/queries";
import { type PageSummary, pageListQueryOptions } from "@/lib/pages";
import { projectErrorMessage } from "@/lib/projects/errors";
import {
  addProjectAgentMutationOptions,
  addProjectMemberMutationOptions,
  createProjectChannelMutationOptions,
  removeProjectAgentMutationOptions,
  removeProjectMemberMutationOptions,
  setChannelProjectMutationOptions,
  updateProjectMutationOptions,
} from "@/lib/projects/mutations";
import {
  type ProjectDetail,
  type ProjectFile,
  type ProjectMember,
  projectChannelChoicesQueryOptions,
  projectChannelsQueryOptions,
  projectFilesQueryOptions,
  projectMemberCandidatesQueryOptions,
  projectMembersQueryOptions,
} from "@/lib/projects/queries";
import { lowerFirst, scheduleText } from "@/lib/routines/form";
import { cn } from "@/lib/utils";
import { shortWhen } from "@/lib/when-label";
import { queryClient } from "@/query-client";
import { ProjectIconMark } from "./project-icon";
import { projectTileTone } from "./projects-list";

export type ProjectTab =
  | "spaces"
  | "tasks"
  | "agents"
  | "files"
  | "pages"
  | "boards"
  | "instructions";

const INSTRUCTIONS_LIMIT = 4000;

function conversationName(channel: ChannelSummary): string {
  return channel.summary || channel.opening || channel.name;
}

function formatSize(bytes: number): string {
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

export function ProjectPage({
  project,
  initialTab = "spaces",
  onTabChange,
}: {
  project: ProjectDetail;
  initialTab?: ProjectTab;
  onTabChange?: (tab: ProjectTab) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [tab, setTab] = useState<ProjectTab>(initialTab);
  // On a phone the strip scrolls; the open tab is never left outside it.
  const tabStrip = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the open tab is what moves the strip.
  useEffect(() => {
    tabStrip.current
      ?.querySelector("[aria-selected=true]")
      ?.scrollIntoView?.({ block: "nearest", inline: "center" });
  }, [tab]);
  const [addingAgent, setAddingAgent] = useState(false);
  const [addingConversation, setAddingConversation] = useState(false);
  const [startingConversation, setStartingConversation] = useState(false);
  const [editingInstructions, setEditingInstructions] = useState(false);
  const [addingMember, setAddingMember] = useState(false);
  const [spaceQuery, setSpaceQuery] = useState("");
  const [pageQuery, setPageQuery] = useState("");

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const selectTab = (next: ProjectTab) => {
    setTab(next);
    onTabChange?.(next);
  };

  const channels = useQuery(projectChannelsQueryOptions(project.id));
  const pages = useQuery(pageListQueryOptions(project.id));
  const boards = useQuery(boardListQueryOptions(project.id));
  const files = useQuery(projectFilesQueryOptions(project.id));
  const members = useQuery(projectMembersQueryOptions(project.id));
  const cardsQuery = useQuery(cardsQueryOptions(project.id, project.agents));

  const projectCards = useMemo(
    () => cardsQuery.data?.cards ?? [],
    [cardsQuery.data],
  );

  const channelList = channels.data?.channels ?? [];
  const fileList = files.data?.files ?? [];
  const pageList = pages.data ?? [];
  const boardList = boards.data ?? [];
  const memberList = members.data?.members ?? [];

  const tabs: Array<{ id: ProjectTab; label: string; count?: number }> = [
    {
      id: "spaces",
      label: t("Spaces"),
      count: channelList.length || project.channelCount,
    },
    {
      id: "tasks",
      label: t("Tasks"),
      count: projectCards.length,
    },
    {
      id: "agents",
      label: t("Agents"),
      count: project.agents.length,
    },
    {
      id: "files",
      label: t("Files"),
      count: fileList.length || project.fileCount,
    },
    {
      id: "pages",
      label: t("Pages"),
      count: pageList.length,
    },
    {
      id: "boards",
      label: t("Boards"),
      count: boardList.length,
    },
    {
      id: "instructions",
      label: t("Instructions"),
    },
  ];

  const showAside = tab === "spaces" || tab === "pages" || tab === "boards";

  return (
    <PageShell
      backButton={{
        label: t("Projects"),
        linkProps: parentLink("/projects"),
      }}
      description={
        project.description ||
        t("Group agents and conversations around the work they belong to.")
      }
      title={project.name}
      width="wide"
    >
      {/* Project header (Figma 200:336440 / 350:41591) */}
      <div className="flex flex-wrap items-start justify-between gap-4 pb-4">
        <div className="flex min-w-0 items-start gap-3.5">
          <span
            className={cn(
              "grid size-12 shrink-0 place-items-center rounded-xl",
              projectTileTone(project.id),
            )}
          >
            <ProjectIconMark className="size-6" icon={project.icon} />
          </span>
          <div className="min-w-0">
            <Link
              className="inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground"
              to="/projects"
            >
              <span>{t("Projects")}</span>
              <IconChevronRight className="size-3" />
            </Link>
            <div className="truncate font-semibold text-[20px] text-foreground leading-6 tracking-[-0.015em]">
              {project.name}
            </div>
            <p className="mt-0.5 text-[12.5px] text-muted-foreground leading-4">
              {project.description ||
                t(
                  "Group agents and conversations around the work they belong to.",
                )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {memberList.length > 0 ? (
            <div className="mr-1 flex items-center -space-x-1.5">
              {memberList.slice(0, 4).map((member) => (
                <span
                  className="grid size-7 place-items-center rounded-full border border-(--border-default) bg-muted font-semibold text-[11px] text-foreground ring-2 ring-background"
                  key={member.userId}
                  title={member.name ?? member.email ?? undefined}
                >
                  {initialsOf({
                    name: member.name,
                    email: member.email ?? "",
                  })}
                </span>
              ))}
            </div>
          ) : null}
          {project.canManage ? (
            <Button
              className="h-8"
              onClick={() => setAddingMember(true)}
              size="sm"
              type="button"
              variant="outline"
            >
              <IconUserPlus className="size-3.5" />
              {t("Add person")}
            </Button>
          ) : null}
          <Button
            className="h-8"
            onClick={() => setStartingConversation(true)}
            size="sm"
            type="button"
          >
            <IconPlus className="size-4" />
            {t("New space")}
          </Button>
          <Button
            aria-label={t("Project options")}
            className="size-8"
            onClick={() => selectTab("instructions")}
            size="icon-sm"
            type="button"
            variant="outline"
          >
            <IconDots className="size-4" />
          </Button>
        </div>
      </div>

      {/* Tab strip (Figma 350:41591) */}
      <div
        className="-mx-8 mb-4 flex items-center gap-[22px] overflow-x-auto border-(--border-default) border-b px-8 max-sm:-mx-4 max-sm:px-4"
        ref={tabStrip}
        role="tablist"
      >
        {tabs.map((item) => {
          const active = tab === item.id;
          return (
            <button
              aria-selected={active}
              className={cn(
                "relative inline-flex shrink-0 items-center gap-1.5 pb-2.5 text-[13px] transition-colors",
                active
                  ? "font-semibold text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-foreground"
                  : "font-medium text-muted-foreground hover:text-foreground",
              )}
              key={item.id}
              onClick={() => selectTab(item.id)}
              role="tab"
              type="button"
            >
              <span>{item.label}</span>
              {typeof item.count === "number" ? (
                <span className="text-[12px] text-muted-foreground tabular-nums">
                  {item.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Main area */}
      <div
        className={cn(
          showAside
            ? "grid grid-cols-1 gap-7 lg:grid-cols-[minmax(0,1fr)_320px]"
            : "block",
        )}
      >
        <div className="min-w-0">
          {tab === "spaces" ? (
            <ProjectSpacesTab
              channels={channels.data?.channels}
              error={channels.error}
              onAdd={() => setAddingConversation(true)}
              onQueryChange={setSpaceQuery}
              onRetry={() => void channels.refetch()}
              onStart={() => setStartingConversation(true)}
              pending={channels.isPending}
              project={project}
              query={spaceQuery}
            />
          ) : tab === "tasks" ? (
            <ProjectTasksTab cards={projectCards} project={project} />
          ) : tab === "pages" ? (
            <ProjectPagesTab
              error={pages.error}
              agents={project.agents}
              onOpen={(pageId) =>
                void navigate({
                  to: "/projects/$projectId/pages/$pageId",
                  params: { projectId: project.id, pageId },
                })
              }
              onQueryChange={setPageQuery}
              onRequestPage={() => setStartingConversation(true)}
              onRetry={() => void pages.refetch()}
              pages={pages.data}
              pending={pages.isPending}
              query={pageQuery}
              retrying={pages.isFetching}
            />
          ) : tab === "boards" ? (
            <ProjectBoardsSection
              boards={boards.data}
              error={boards.error}
              onRetry={() => void boards.refetch()}
              pending={boards.isPending}
              projectId={project.id}
              projectName={project.name}
              retrying={boards.isFetching}
            />
          ) : tab === "agents" ? (
            <div className="space-y-6">
              <ProjectBotsSection
                onAdd={() => setAddingAgent(true)}
                project={project}
              />
              <ProjectMembersSection
                onAdd={() => setAddingMember(true)}
                project={project}
              />
            </div>
          ) : tab === "files" ? (
            <ProjectFilesSection
              error={files.error}
              files={files.data?.files}
              onRetry={() => void files.refetch()}
              pending={files.isPending}
              retrying={files.isFetching}
            />
          ) : (
            <ProjectInstructionsSection
              onEdit={() => setEditingInstructions(true)}
              project={project}
            />
          )}
        </div>

        {showAside ? (
          <aside className="space-y-4">
            {/* Agents card */}
            <div className="rounded-xl border border-(--border-default) bg-card p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="font-semibold text-[13px] text-foreground">
                  {t("Agents")}
                </h2>
                {project.canManage ? (
                  <button
                    className="font-medium text-[12px] text-blue-600 hover:underline dark:text-blue-400"
                    onClick={() => setAddingAgent(true)}
                    type="button"
                  >
                    {t("Add")}
                  </button>
                ) : null}
              </div>
              {project.agents.length === 0 ? (
                <p className="text-[12px] text-muted-foreground">
                  {t("No agents in this project yet.")}
                </p>
              ) : (
                <ul className="space-y-2.5">
                  {project.agents.map((agent) => (
                    <li className="flex items-center gap-2.5" key={agent.id}>
                      <AgentFace
                        imageUrl={agent.avatarImageUrl}
                        name={agent.name}
                        seed={agent.avatarSeed}
                        size={24}
                      />
                      <span className="truncate font-medium text-[13px] text-foreground">
                        {agent.name}
                      </span>
                      {agent.title ? (
                        <span className="truncate text-[12px] text-muted-foreground">
                          {agent.title}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Instructions card */}
            <div className="rounded-xl border border-(--border-default) bg-card p-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="font-semibold text-[13px] text-foreground">
                  {t("Project instructions")}
                </h2>
                {project.canManage ? (
                  <button
                    className="font-medium text-[12px] text-blue-600 hover:underline dark:text-blue-400"
                    onClick={() => setEditingInstructions(true)}
                    type="button"
                  >
                    {project.instructions.trim() ? t("Edit") : t("Write")}
                  </button>
                ) : null}
              </div>
              <p className="whitespace-pre-wrap text-[12.5px] text-muted-foreground leading-5">
                {project.instructions.trim()
                  ? project.instructions
                  : t(
                      "No instructions yet. Tell the agents how to work in this project: tone, templates, what never to do.",
                    )}
              </p>
            </div>

            {/* Recent files card */}
            <div className="rounded-xl border border-(--border-default) bg-card p-4">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <h2 className="font-semibold text-[13px] text-foreground">
                  {fileList.length > 0 ? t("Recent files") : t("Files")}
                </h2>
                {fileList.length > 0 ? (
                  <button
                    className="font-medium text-[12px] text-blue-600 hover:underline dark:text-blue-400"
                    onClick={() => selectTab("files")}
                    type="button"
                  >
                    {t("See all {{count}}", {
                      count: project.fileCount || fileList.length,
                    })}
                  </button>
                ) : null}
              </div>
              {fileList.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-lg border border-(--border-default) border-dashed px-4 py-6 text-center">
                  <IconFolder className="mb-1.5 size-4 text-muted-foreground" />
                  <p className="font-medium text-[12.5px] text-foreground">
                    {t("Drop files here")}
                  </p>
                  <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                    {t("or choose from your computer")}
                  </p>
                </div>
              ) : (
                <ul className="space-y-2">
                  {fileList.slice(0, 3).map((file) => (
                    <li
                      className="flex items-center gap-2 text-[12.5px] text-foreground"
                      key={file.id}
                    >
                      <IconFolder className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{file.name}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </aside>
        ) : null}
      </div>

      <AddProjectAgentDialog
        onOpenChange={setAddingAgent}
        open={addingAgent}
        project={project}
      />
      <AddProjectMemberDialog
        onOpenChange={setAddingMember}
        open={addingMember}
        project={project}
      />
      <AddProjectConversationDialog
        onOpenChange={setAddingConversation}
        open={addingConversation}
        project={project}
      />
      <NewProjectConversationDialog
        onOpenChange={setStartingConversation}
        open={startingConversation}
        project={project}
      />
      <ProjectInstructionsDialog
        onOpenChange={setEditingInstructions}
        open={editingInstructions}
        project={project}
      />
    </PageShell>
  );
}

function ProjectSpacesTab({
  project,
  channels,
  pending,
  error,
  query,
  onQueryChange,
  onAdd,
  onRetry,
  onStart,
}: {
  project: ProjectDetail;
  channels: ChannelSummary[] | undefined;
  pending: boolean;
  error: unknown;
  query: string;
  onQueryChange: (value: string) => void;
  onAdd: () => void;
  onRetry: () => void;
  onStart: () => void;
}) {
  const { t, i18n } = useTranslation();
  const list = channels ?? [];
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return list;
    return list.filter((ch) =>
      conversationName(ch).toLowerCase().includes(term),
    );
  }, [list, query]);

  if (pending) return <LoadingRows />;
  if (error) {
    return (
      <LoadError
        message={t("Couldn't load conversations in this project.")}
        onRetry={onRetry}
      />
    );
  }
  if (list.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
        <span className="mb-3 grid size-10 place-items-center rounded-[10px] bg-(--bg-muted) text-muted-foreground">
          <IconMessages className="size-5" />
        </span>
        <h2 className="font-semibold text-[16px] text-foreground">
          {t("No spaces yet")}
        </h2>
        <p className="mt-1 max-w-[380px] text-[12.5px] text-muted-foreground leading-5">
          {t(
            "Open a space here or bring an existing one. The project's agents already read the instructions.",
          )}
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {project.canManage ? (
            <Button
              className="h-8"
              onClick={onAdd}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("Add existing space")}
            </Button>
          ) : null}
          <Button className="h-8" onClick={onStart} size="sm" type="button">
            <IconPlus className="size-4" />
            {t("New space")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative w-full max-w-[260px]">
          <IconSearch className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label={t("Search spaces")}
            className="h-8 pl-8 text-[13px]"
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={t("Search spaces")}
            value={query}
          />
        </div>
        {project.canManage ? (
          <Button
            className="h-8"
            onClick={onAdd}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("Add existing space")}
          </Button>
        ) : null}
      </div>

      <div className="divide-y divide-(--border-default)/60">
        {filtered.map((channel, index) => {
          const leadAgent =
            project.agents[index % Math.max(1, project.agents.length)];
          const isWorking = Boolean(
            (channel as ChannelSummary & { working?: boolean }).working,
          );
          const preview =
            (channel as ChannelSummary & { lastMessagePreview?: string })
              .lastMessagePreview ??
            channel.opening ??
            "";
          return (
            <Link
              className={cn(
                "flex items-center justify-between gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-muted/50",
                index === 0 && "bg-muted/35",
              )}
              key={channel.id}
              params={{ channelId: channel.id }}
              to="/channel/$channelId"
            >
              <span className="flex min-w-0 items-center gap-3">
                {leadAgent ? (
                  <AgentFace
                    imageUrl={leadAgent.avatarImageUrl}
                    name={leadAgent.name}
                    seed={leadAgent.avatarSeed}
                    size={30}
                    state={isWorking ? "working" : "idle"}
                  />
                ) : (
                  <ChannelAvatar participantIds={[]} />
                )}
                <span className="min-w-0">
                  <span className="flex items-center gap-2">
                    <span className="truncate font-semibold text-[13.5px] text-foreground">
                      {conversationName(channel)}
                    </span>
                    {leadAgent ? (
                      <span className="shrink-0 text-[12px] text-muted-foreground">
                        {leadAgent.name}
                      </span>
                    ) : null}
                  </span>
                  {preview ? (
                    <span
                      className={cn(
                        "mt-0.5 block truncate text-[12px]",
                        isWorking
                          ? "font-medium text-blue-600 dark:text-blue-400"
                          : "text-muted-foreground",
                      )}
                    >
                      {preview}
                    </span>
                  ) : null}
                </span>
              </span>
              <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">
                {shortWhen(channel.lastMessageAt, i18n.language)}
              </span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

const TASK_COLUMNS: Array<{
  status: CardStatus;
  label: string;
  tone: string;
}> = [
  { status: "backlog", label: "Backlog", tone: "text-muted-foreground" },
  { status: "todo", label: "A fazer", tone: "text-foreground" },
  {
    status: "in_progress",
    label: "Em andamento",
    tone: "text-blue-600 dark:text-blue-400",
  },
  {
    status: "in_review",
    label: "Em revisão",
    tone: "text-amber-600 dark:text-amber-400",
  },
  {
    status: "done",
    label: "Concluído",
    tone: "text-emerald-600 dark:text-emerald-400",
  },
];

function ProjectTasksTab({
  project,
  cards,
}: {
  project: ProjectDetail;
  cards: BoardCard[];
}) {
  const { t } = useTranslation();
  const [filterText, setFilterText] = useState("");
  const [viewMode, setViewMode] = useState<"board" | "list">("board");

  const filtered = useMemo(() => {
    const term = filterText.trim().toLowerCase();
    if (!term) return cards;
    return cards.filter(
      (c) =>
        c.title.toLowerCase().includes(term) ||
        c.code.toLowerCase().includes(term),
    );
  }, [cards, filterText]);

  const byStatus = useMemo(() => {
    const map = new Map<CardStatus, BoardCard[]>();
    for (const status of CARD_STATUSES) map.set(status, []);
    for (const card of filtered) {
      const bucket = map.get(card.status);
      if (bucket) bucket.push(card);
    }
    return map;
  }, [filtered]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-[220px]">
            <IconSearch className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t("Filter tasks")}
              className="h-8 pl-8 text-[13px]"
              onChange={(event) => setFilterText(event.target.value)}
              placeholder={t("Filter tasks")}
              value={filterText}
            />
          </div>
          <div className="inline-flex items-center rounded-lg border border-(--border-default) bg-muted/40 p-0.5 text-[12px]">
            <button
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium",
                viewMode === "board"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground",
              )}
              onClick={() => setViewMode("board")}
              type="button"
            >
              <IconLayoutKanban className="size-3.5" />
              {t("Board")}
            </button>
            <button
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium",
                viewMode === "list"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground",
              )}
              onClick={() => setViewMode("list")}
              type="button"
            >
              <IconList className="size-3.5" />
              {t("List")}
            </button>
          </div>
          <Button className="h-8" size="sm" type="button" variant="outline">
            <IconAdjustmentsHorizontal className="size-3.5" />
            {t("Filters")}
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <Button
            className="h-8"
            render={<Link to="/tasks/board" />}
            size="sm"
            variant="outline"
          >
            <IconExternalLink className="size-3.5" />
            {t("Open in Tasks")}
          </Button>
          <Button className="h-8" render={<Link to="/tasks/board" />} size="sm">
            <IconPlus className="size-4" />
            {t("New task")}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {TASK_COLUMNS.map((col) => {
          const items = byStatus.get(col.status) ?? [];
          return (
            <div className="flex min-w-0 flex-col gap-2" key={col.status}>
              <div className="flex items-center justify-between px-1">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[12.5px] text-foreground">
                  {col.status === "done" ? (
                    <IconCircleCheck className={cn("size-3.5", col.tone)} />
                  ) : col.status === "in_progress" ? (
                    <IconClock className={cn("size-3.5", col.tone)} />
                  ) : (
                    <IconCircleDashed className={cn("size-3.5", col.tone)} />
                  )}
                  <span>{col.label}</span>
                  <span className="font-normal text-muted-foreground tabular-nums">
                    {items.length}
                  </span>
                </span>
                <IconPlus className="size-3.5 text-muted-foreground" />
              </div>

              <div className="flex min-h-[340px] flex-col gap-2 rounded-xl bg-muted/40 p-2">
                {items.length === 0 ? (
                  <p className="py-4 text-center text-[12px] text-muted-foreground">
                    {t("Nothing here")}
                  </p>
                ) : (
                  items.map((card) => {
                    const agent = project.agents.find(
                      (a) => a.id === card.assignee?.id,
                    );
                    const isHigh =
                      card.priority === "alta" || card.priority === "urgente";
                    return (
                      <div
                        className="rounded-lg border border-(--border-default) bg-card p-3 shadow-2xs"
                        key={card.id}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-muted-foreground tabular-nums">
                            {card.code}
                          </span>
                          {isHigh ? (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-medium text-[10.5px] text-amber-700 dark:text-amber-300">
                              ↑ Alta
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-1.5 font-medium text-[13px] text-foreground leading-snug">
                          {card.title}
                        </p>
                        {card.labels && card.labels.length > 0 ? (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {card.labels.map((label) => (
                              <span
                                className="inline-flex items-center gap-1 rounded-md border border-(--border-default) px-1.5 py-0.5 text-[11px] text-muted-foreground"
                                key={label}
                              >
                                <span className="size-1.5 rounded-full bg-blue-500" />
                                {label}
                              </span>
                            ))}
                          </div>
                        ) : null}
                        {card.taskStatus === "working" ? (
                          <p className="mt-2 font-medium text-[11.5px] text-blue-600 dark:text-blue-400">
                            ••• Trabalhando
                          </p>
                        ) : card.taskStatus === "failed" ? (
                          <p className="mt-2 inline-flex items-center gap-1 font-medium text-[11.5px] text-destructive">
                            <IconAlertTriangle className="size-3.5" />
                            Não terminou
                          </p>
                        ) : null}
                        <div className="mt-2.5 flex items-center justify-between gap-2 text-[11.5px] text-muted-foreground">
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            {agent ? (
                              <AgentFace
                                imageUrl={agent.avatarImageUrl}
                                name={agent.name}
                                seed={agent.avatarSeed}
                                size={18}
                              />
                            ) : card.assignee?.avatarSeed ? (
                              <AgentFace
                                imageUrl={card.assignee.imageUrl}
                                name={card.assignee.name}
                                seed={card.assignee.avatarSeed}
                                size={18}
                              />
                            ) : null}
                            <span className="truncate">
                              {agent?.name ?? card.assignee?.name ?? ""}
                            </span>
                          </span>
                          <span className="inline-flex shrink-0 items-center gap-2 tabular-nums">
                            {card.dueOn ? (
                              <span className="inline-flex items-center gap-0.5">
                                <IconCalendar className="size-3" />
                                {card.dueOn}
                              </span>
                            ) : null}
                            {card.commentCount ? (
                              <span className="inline-flex items-center gap-0.5">
                                <IconMessage className="size-3" />
                                {card.commentCount}
                              </span>
                            ) : null}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ProjectPagesTab({
  agents,
  pages,
  pending,
  error,
  onRetry,
  retrying,
  query,
  onQueryChange,
  onOpen,
  onRequestPage,
}: {
  agents: ProjectDetail["agents"];
  pages: PageSummary[] | undefined;
  pending: boolean;
  error: unknown;
  onRetry: () => void;
  retrying?: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  onOpen: (pageId: string) => void;
  onRequestPage: () => void;
}) {
  const { t, i18n } = useTranslation();
  const filtered = useMemo(() => {
    const list = pages ?? [];
    const term = query.trim().toLowerCase();
    if (!term) return list;
    return list.filter((p) => p.title.toLowerCase().includes(term));
  }, [pages, query]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="relative min-w-0 max-w-[260px] flex-1">
          <IconSearch className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label={t("Search pages")}
            className="h-8 pl-8 text-[13px]"
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={t("Search pages")}
            value={query}
          />
        </div>
        <Button
          className="h-8"
          onClick={onRequestPage}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("Request a page")}
        </Button>
      </div>

      {pending ? (
        <LoadingRows className="px-0" rows={2} />
      ) : error ? (
        <LoadError
          message={t("Couldn't load this project's pages.")}
          onRetry={onRetry}
          retrying={retrying}
        />
      ) : !pages || pages.length === 0 ? (
        <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
          <span className="mb-2.5 grid size-10 place-items-center rounded-[10px] bg-(--bg-muted) text-muted-foreground">
            <IconFileText className="size-5" />
          </span>
          <p className="font-semibold text-[15px] text-foreground">
            {t("No pages yet")}
          </p>
          <p className="mt-1 max-w-[380px] text-[12.5px] text-muted-foreground">
            {t(
              "Ask an agent to build a page in a conversation and save it to this project.",
            )}
          </p>
          <Button
            className="mt-4 h-8"
            onClick={onRequestPage}
            size="sm"
            type="button"
          >
            {t("Request a page")}
          </Button>
        </div>
      ) : (
        <div>
          {filtered.map((page) => {
            const owner = agents.find(
              (agent) => agent.id === page.ownerAgentId,
            )?.name;
            return (
              <button
                className="flex h-[59px] w-full items-center justify-between gap-3 rounded-lg px-2.5 text-left outline-none transition-colors hover:bg-(--bg-selected) focus-visible:bg-(--bg-selected) focus-visible:ring-2 focus-visible:ring-(--border-focus)"
                key={page.id}
                onClick={() => onOpen(page.id)}
                type="button"
              >
                <span className="flex min-w-0 items-center gap-3">
                  <IconFileText className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0">
                    <span className="flex min-w-0 items-baseline gap-2 leading-[17px]">
                      <span className="truncate font-semibold text-[13.5px] text-foreground">
                        {page.title}
                      </span>
                      {owner ? (
                        <span className="shrink-0 text-[12px] text-muted-foreground">
                          {owner}
                        </span>
                      ) : null}
                    </span>
                    <span
                      className={cn(
                        "mt-0.5 block truncate text-[12.5px] leading-4 tabular-nums",
                        page.refreshCron
                          ? "text-blue-600 dark:text-blue-400"
                          : "text-muted-foreground",
                      )}
                    >
                      v{page.currentVersion} ·{" "}
                      {page.refreshCron
                        ? t("updates {{when}}", {
                            when: lowerFirst(
                              scheduleText(describeCron(page.refreshCron)),
                            ),
                          })
                        : page.automationId
                          ? t("updates when the tasks change")
                          : t("saved from conversation")}
                    </span>
                  </span>
                </span>
                <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">
                  {shortWhen(page.updatedAt, i18n.language)}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ProjectBotsSection({
  project,
  onAdd,
}: {
  project: ProjectDetail;
  onAdd: () => void;
}) {
  const { t } = useTranslation();
  const remove = useMutation(
    removeProjectAgentMutationOptions(queryClient, project.id),
  );
  return (
    <PageSection
      action={
        project.canManage ? (
          <Button onClick={onAdd} size="sm" variant="ghost">
            <IconPlus />
            {t("Add agent")}
          </Button>
        ) : null
      }
      title={t("Agents")}
    >
      {project.agents.length === 0 ? (
        <PageEmpty icon={IconUsers} title={t("No agents in this project")}>
          {project.canManage
            ? t("Add an agent to start a conversation here.")
            : t("The owner hasn't added any agents yet.")}
        </PageEmpty>
      ) : (
        <PageRows>
          {project.agents.map((agent) => (
            <Item key={agent.id} size="sm">
              <ItemMedia>
                <ChannelAvatar participantIds={[agent.id]} size={28} />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{agent.name}</ItemTitle>
                <ItemDescription>
                  <KeepHyphenated>{agent.title ?? ""}</KeepHyphenated>
                </ItemDescription>
              </ItemContent>
              {project.canManage ? (
                <ItemActions>
                  <Button
                    aria-label={t("Remove {{name}} from this project", {
                      name: agent.name,
                    })}
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(agent.id)}
                    size="icon-sm"
                    variant="ghost"
                  >
                    <IconTrash />
                  </Button>
                </ItemActions>
              ) : null}
            </Item>
          ))}
        </PageRows>
      )}
      {remove.error ? (
        <p className="mt-3 text-destructive text-sm" role="alert">
          {projectErrorMessage(remove.error, t)}
        </p>
      ) : null}
      {project.canManage && project.agents.length > 0 ? (
        <p className="mt-3 text-muted-foreground text-sm">
          {t(
            "Removing an agent stops offering it in new conversations; conversations that already use it stay as they are.",
          )}
        </p>
      ) : null}
    </PageSection>
  );
}

function ProjectInstructionsSection({
  project,
  onEdit,
}: {
  project: ProjectDetail;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  return (
    <PageSection
      action={
        project.canManage ? (
          <Button onClick={onEdit} size="sm" variant="ghost">
            {t("Edit")}
          </Button>
        ) : null
      }
      description={t(
        "Applies to new runs of built-in agents in this project. Your own standing instructions still win where they conflict.",
      )}
      title={t("Instructions")}
    >
      <PageCard className="mt-4">
        {project.instructions ? (
          <p className="whitespace-pre-wrap text-sm leading-relaxed">
            {project.instructions}
          </p>
        ) : (
          <p className="text-muted-foreground text-sm">
            {t("No instructions yet.")}
          </p>
        )}
      </PageCard>
    </PageSection>
  );
}

function ProjectFilesSection({
  files,
  pending,
  error,
  onRetry,
  retrying,
}: {
  files: ProjectFile[] | undefined;
  pending: boolean;
  error: unknown;
  onRetry: () => void;
  retrying?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <PageSection
      description={t(
        "Files shared in this project's conversations, in read-only form.",
      )}
      title={t("Files")}
    >
      {pending ? (
        <LoadingRows className="px-0" rows={2} />
      ) : error ? (
        <LoadError
          message={t("Couldn't load this project's files.")}
          onRetry={onRetry}
          retrying={retrying}
        />
      ) : !files || files.length === 0 ? (
        <PageEmpty icon={IconFileText} title={t("No files yet")}>
          {t("Files shared in this project's conversations appear here.")}
        </PageEmpty>
      ) : (
        <PageRows>
          {files.map((file) => (
            <Item
              key={file.id}
              render={
                <a
                  href={`/api/attachments/${file.id}`}
                  rel="noreferrer"
                  target="_blank"
                />
              }
              size="sm"
            >
              <ItemMedia variant="icon">
                <IconFileText />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{file.name}</ItemTitle>
                <ItemDescription>
                  {formatSize(file.sizeBytes)} · {file.channelName} ·{" "}
                  {new Date(file.createdAt).toLocaleDateString()}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

function AddProjectAgentDialog({
  project,
  open,
  onOpenChange,
}: {
  project: ProjectDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const agents = useQuery({
    ...agentListQueryOptions(),
    enabled: open,
  });
  const add = useMutation(
    addProjectAgentMutationOptions(queryClient, project.id),
  );
  const existing = new Set(project.agents.map((agent) => agent.id));
  const choices = agents.data?.filter((agent) => !existing.has(agent.id));
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) add.reset();
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Add agent")}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4">
          {agents.isPending ? (
            <LoadingRows className="px-0" rows={2} />
          ) : agents.error && agents.data === undefined ? (
            <LoadError
              message={t("Couldn't load your agents.")}
              onRetry={() => void agents.refetch()}
              retrying={agents.isFetching}
            />
          ) : !choices || choices.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("Every agent is already in this project.")}
            </p>
          ) : (
            <PageRows>
              {choices.map((agent) => (
                <Item key={agent.id} size="sm">
                  <ItemMedia>
                    <ChannelAvatar participantIds={[agent.id]} size={28} />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{agent.name}</ItemTitle>
                    <ItemDescription>
                      <KeepHyphenated>{agent.title ?? ""}</KeepHyphenated>
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      disabled={add.isPending}
                      onClick={() =>
                        add.mutate(agent.id, {
                          onSuccess: () => onOpenChange(false),
                        })
                      }
                      size="sm"
                      variant="outline"
                    >
                      {t("Add")}
                    </Button>
                  </ItemActions>
                </Item>
              ))}
            </PageRows>
          )}
          {add.error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {projectErrorMessage(add.error, t)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("Close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ProjectMembersSection({
  project,
  onAdd,
}: {
  project: ProjectDetail;
  onAdd: () => void;
}) {
  const { t } = useTranslation();
  const members = useQuery(projectMembersQueryOptions(project.id));
  const add = useMutation(
    addProjectMemberMutationOptions(queryClient, project.id),
  );
  const remove = useMutation(
    removeProjectMemberMutationOptions(queryClient, project.id),
  );
  // The server's own verdict on this list; the project's flag is the fallback while it loads.
  const canManage = members.data?.canManage ?? project.canManage;
  const removeMember = (member: ProjectMember) =>
    remove.mutate(member.userId, {
      onSuccess: () =>
        toast.add({
          title: t("{{name}} was removed from the project.", {
            name: member.name,
          }),
          timeout: 8000,
          actionProps: {
            children: t("Undo"),
            onClick: () => add.mutate(member.userId),
          },
        }),
    });
  return (
    <PageSection
      action={
        canManage ? (
          <Button onClick={onAdd} size="sm" variant="ghost">
            <IconPlus />
            {t("Add person")}
          </Button>
        ) : null
      }
      description={t(
        "Only these people and administrators can open this project.",
      )}
      title={t("Members")}
    >
      {members.isPending ? (
        <LoadingRows className="px-0" rows={2} />
      ) : members.error || !members.data ? (
        <LoadError
          message={t("Couldn't load this project's members.")}
          onRetry={() => void members.refetch()}
          retrying={members.isFetching}
        />
      ) : (
        <PageRows>
          {members.data.members.map((member) => (
            <Item className="flex-nowrap" key={member.userId} size="sm">
              <ItemMedia>
                <span
                  aria-hidden
                  className="grid size-7 place-items-center rounded-full border border-border font-medium text-[11px] text-muted-foreground uppercase"
                >
                  {initialsOf({
                    name: member.name,
                    email: member.email ?? "",
                  })}
                </span>
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle
                  className="line-clamp-none block w-full min-w-0 truncate"
                  title={member.name}
                >
                  {member.name}
                </ItemTitle>
                {member.email ? (
                  <ItemDescription
                    className="line-clamp-none block truncate whitespace-nowrap!"
                    title={member.email}
                  >
                    {member.email}
                  </ItemDescription>
                ) : null}
              </ItemContent>
              <ItemActions className="shrink-0">
                <span className="text-muted-foreground text-xs">
                  {member.role === "owner" ? t("Project owner") : t("Member")}
                </span>
                {canManage && member.role !== "owner" ? (
                  <Button
                    aria-label={t("Remove {{name}} from this project", {
                      name: member.name,
                    })}
                    disabled={remove.isPending}
                    onClick={() => removeMember(member)}
                    size="icon-sm"
                    variant="ghost"
                  >
                    <IconTrash />
                  </Button>
                ) : null}
              </ItemActions>
            </Item>
          ))}
        </PageRows>
      )}
      {remove.error || add.error ? (
        <p className="mt-3 text-destructive text-sm" role="alert">
          {projectErrorMessage(remove.error ?? add.error, t)}
        </p>
      ) : null}
    </PageSection>
  );
}

function AddProjectMemberDialog({
  project,
  open,
  onOpenChange,
}: {
  project: ProjectDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const people = useQuery({
    ...projectMemberCandidatesQueryOptions(project.id, search.trim()),
    enabled: open,
  });
  const add = useMutation(
    addProjectMemberMutationOptions(queryClient, project.id),
  );
  const choices = people.data ?? [];
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) {
          setSearch("");
          add.reset();
        }
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Add person")}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4">
          <Input
            aria-label={t("Search people")}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("Search people")}
            value={search}
          />
          {people.isPending ? (
            <LoadingRows className="mt-3 px-0" rows={2} />
          ) : people.error ? (
            <LoadError
              className="mt-3"
              message={t("Couldn't load the people in your workspace.")}
              onRetry={() => void people.refetch()}
              retrying={people.isFetching}
            />
          ) : choices.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {search.trim()
                ? t("No one found")
                : t("Everyone in your workspace is already in this project.")}
            </p>
          ) : (
            <div className="max-h-80 overflow-y-auto">
              <PageRows className="mt-0">
                {choices.map((person) => {
                  const name = person.name?.trim() || person.email;
                  return (
                    <Item className="flex-nowrap" key={person.id} size="sm">
                      <ItemMedia>
                        <span
                          aria-hidden
                          className="grid size-7 place-items-center rounded-full border border-border font-medium text-[11px] text-muted-foreground uppercase"
                        >
                          {initialsOf(person)}
                        </span>
                      </ItemMedia>
                      <ItemContent className="min-w-0">
                        <ItemTitle
                          className="line-clamp-none block w-full min-w-0 truncate"
                          title={name}
                        >
                          {name}
                        </ItemTitle>
                        <ItemDescription
                          className="line-clamp-none block truncate whitespace-nowrap!"
                          title={person.email}
                        >
                          {person.email}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions className="shrink-0">
                        <Button
                          aria-label={t("Add {{name}} to this project", {
                            name,
                          })}
                          disabled={add.isPending}
                          onClick={() =>
                            add.mutate(person.id, {
                              onSuccess: () => onOpenChange(false),
                            })
                          }
                          size="sm"
                          variant="outline"
                        >
                          {t("Add")}
                        </Button>
                      </ItemActions>
                    </Item>
                  );
                })}
              </PageRows>
            </div>
          )}
          {add.error ? (
            <p className="text-destructive text-sm" role="alert">
              {projectErrorMessage(add.error, t)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("Close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AddProjectConversationDialog({
  project,
  open,
  onOpenChange,
}: {
  project: ProjectDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const channels = useQuery({
    ...projectChannelChoicesQueryOptions(),
    enabled: open,
  });
  const move = useMutation(setChannelProjectMutationOptions(queryClient));
  const needle = search.trim().toLowerCase();
  const choices = (channels.data?.channels ?? []).filter(
    (channel) =>
      channel.projectId !== project.id &&
      (!needle ||
        conversationName(channel).toLowerCase().includes(needle) ||
        channel.name.toLowerCase().includes(needle)),
  );
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) {
          setSearch("");
          move.reset();
        }
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Add conversation")}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4">
          <Input
            aria-label={t("Search conversations")}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("Search conversations")}
            value={search}
          />
          {channels.isPending ? (
            <LoadingRows className="mt-3 px-0" rows={2} />
          ) : channels.error ? (
            <LoadError
              className="mt-3"
              message={t("Couldn't load your conversations.")}
              onRetry={() => void channels.refetch()}
              retrying={channels.isFetching}
            />
          ) : choices.length === 0 ? (
            <p className="mt-3 text-muted-foreground text-sm">
              {t("No conversations available to add.")}
            </p>
          ) : (
            <div className="mt-3">
              <PageRows>
                {choices.map((channel) => (
                  <Item key={channel.id} size="sm">
                    <ItemMedia variant="icon">
                      <IconMessages />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{conversationName(channel)}</ItemTitle>
                      <ItemDescription>{channel.name}</ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <Button
                        disabled={move.isPending}
                        onClick={() =>
                          move.mutate(
                            { channelId: channel.id, projectId: project.id },
                            { onSuccess: () => onOpenChange(false) },
                          )
                        }
                        size="sm"
                        variant="outline"
                      >
                        {t("Add")}
                      </Button>
                    </ItemActions>
                  </Item>
                ))}
              </PageRows>
            </div>
          )}
          {move.error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {projectErrorMessage(move.error, t)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("Cancel")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NewProjectConversationDialog({
  project,
  open,
  onOpenChange,
}: {
  project: ProjectDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [agentId, setAgentId] = useState<string | null>(null);
  const create = useMutation(createProjectChannelMutationOptions(queryClient));
  const agent = project.agents.find((candidate) => candidate.id === agentId);
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) {
          setAgentId(null);
          create.reset();
        }
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("New conversation")}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4">
          {project.agents.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("Add an agent to this project first.")}
            </p>
          ) : (
            <PageRows>
              {project.agents.map((candidate) => (
                <Item
                  key={candidate.id}
                  render={
                    <button
                      aria-pressed={agentId === candidate.id}
                      className={cnChoice(agentId === candidate.id)}
                      onClick={() => setAgentId(candidate.id)}
                      type="button"
                    />
                  }
                  size="sm"
                >
                  <ItemMedia>
                    <ChannelAvatar participantIds={[candidate.id]} size={28} />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{candidate.name}</ItemTitle>
                    <ItemDescription>{candidate.title}</ItemDescription>
                  </ItemContent>
                </Item>
              ))}
            </PageRows>
          )}
          {create.error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {projectErrorMessage(create.error, t)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("Cancel")}
          </Button>
          <Button
            disabled={!agent || create.isPending}
            onClick={() => {
              if (!agent) return;
              create.mutate(
                { agentId: agent.id, projectId: project.id },
                {
                  onSuccess: (channel) =>
                    void navigate({
                      params: { channelId: channel.id },
                      to: "/channel/$channelId",
                    }),
                },
              );
            }}
            type="button"
          >
            {create.isPending ? t("Creating…") : t("Create conversation")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function cnChoice(chosen: boolean): string {
  return chosen ? "bg-accent/60" : "";
}

function ProjectInstructionsDialog({
  project,
  open,
  onOpenChange,
}: {
  project: ProjectDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const update = useMutation(
    updateProjectMutationOptions(queryClient, project.id),
  );
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? project.instructions;
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) {
          setDraft(null);
          update.reset();
        }
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Project instructions")}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="project-instructions">
                {t("Instructions")}
              </FieldLabel>
              <Textarea
                id="project-instructions"
                maxLength={INSTRUCTIONS_LIMIT}
                onChange={(event) => setDraft(event.target.value)}
                rows={8}
                value={text}
              />
              <FieldDescription>
                {text.length}/{INSTRUCTIONS_LIMIT}
              </FieldDescription>
            </Field>
          </FieldGroup>
          {update.error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {projectErrorMessage(update.error, t)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            disabled={update.isPending}
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("Cancel")}
          </Button>
          <Button
            disabled={update.isPending || text.length > INSTRUCTIONS_LIMIT}
            onClick={() =>
              update.mutate(
                { instructions: text },
                { onSuccess: () => onOpenChange(false) },
              )
            }
            type="button"
          >
            {update.isPending ? t("Saving…") : t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
