import {
  IconAdjustmentsHorizontal,
  IconChevronDown,
  IconClock,
  IconDots,
  IconFile,
  IconFilter,
  IconFolder,
  IconFolderPlus,
  IconFolders,
  IconLayoutGrid,
  IconList,
  IconPlus,
  IconRobot,
  IconSearch,
  IconUsers,
} from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { PageShell } from "@/components/layout/page-shell";
import {
  DeleteFolderDialog,
  FolderMoveDialog,
  FolderNameDialog,
} from "@/components/library/library-dialogs";
import {
  badgeOf,
  badgeTone,
  FileTypeTag,
  LibraryFileMenuItems,
  receivedLabel,
  useLibraryFileMove,
} from "@/components/library/library-file-actions";
import { LibraryPreviewPanel } from "@/components/library/library-preview";
import { LibraryThumbnail } from "@/components/library/library-thumbnail";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FilterChip } from "@/components/ui/filter-chip";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { formatFileSize } from "@/lib/files/delivered";
import { icons } from "@/lib/icons";
import {
  type LibraryFile,
  type LibraryFilter,
  type LibraryFolder,
  type LibraryKind,
  libraryCountsQueryOptions,
  libraryFoldersQueryOptions,
  libraryPageQueryOptions,
} from "@/lib/library/queries";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

type Scope =
  | { kind: "all" }
  | { kind: "recent" }
  | { kind: "root" }
  | { kind: "folder"; id: string }
  | { kind: "agent"; id: string };

type TypeTab = "all" | "images" | "documents" | "code" | "media" | "other";

const TYPE_TABS: { id: TypeTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "images", label: "Images" },
  { id: "documents", label: "Documents" },
  { id: "code", label: "Code" },
  { id: "media", label: "Media" },
  { id: "other", label: "Others" },
];

const RECENT_DAYS = 7;
const RECENT_FROM = () =>
  new Date(Date.now() - RECENT_DAYS * 24 * 60 * 60 * 1000).toISOString();

function groupOf(kind: LibraryKind): TypeTab {
  if (kind === "image") return "images";
  if (kind === "audio" || kind === "video") return "media";
  if (kind === "code") return "code";
  if (kind === "none") return "other";
  return "documents";
}

function countLabel(count: number, more: boolean): string {
  return `${count}${more ? "+" : ""}`;
}

function scopeFilter(scope: Scope, q: string): LibraryFilter {
  return {
    ...(q ? { q } : {}),
    ...(scope.kind === "folder" ? { folderId: scope.id } : {}),
    ...(scope.kind === "root" ? { folderId: "root" as const } : {}),
    ...(scope.kind === "agent" ? { agentId: scope.id } : {}),
    ...(scope.kind === "recent" ? { from: RECENT_FROM() } : {}),
  };
}

/** The library's own rail: smart lists, agents and personal folders. */
function LibraryRail({
  agents,
  counts,
  countsMore,
  folders,
  onAllAgents,
  onDeleteFolder,
  onMoveFolder,
  onNewFolder,
  onPickAgent,
  onPickFolder,
  onScope,
  onSearch,
  onRenameFolder,
  scope,
  search,
  withAgents = true,
  withSearch = true,
}: {
  /** The page's own bar has the search and the Agent filter on a computer (Figma 150:328747). */
  withAgents?: boolean;
  withSearch?: boolean;
  agents: readonly AgentProfile[];
  counts: readonly LibraryFile[];
  countsMore: boolean;
  folders: readonly LibraryFolder[];
  onAllAgents: () => void;
  onDeleteFolder: (folder: LibraryFolder) => void;
  onMoveFolder: (folder: LibraryFolder) => void;
  onNewFolder: () => void;
  onPickAgent: (agent: AgentProfile) => void;
  onPickFolder: (folder: LibraryFolder) => void;
  onScope: (scope: Scope) => void;
  onSearch: (value: string) => void;
  onRenameFolder: (folder: LibraryFolder) => void;
  scope: Scope;
  search: string;
}) {
  const { t } = useTranslation();
  const recent = counts.filter(
    (file) =>
      Date.parse(file.lastSeenAt) >=
      Date.now() - RECENT_DAYS * 24 * 60 * 60 * 1000,
  ).length;
  const root = counts.filter((file) => file.folder === null).length;
  const count = (n: number) => countLabel(n, countsMore);
  const roots = folders.filter((folder) => folder.parentId === null);
  const children = (id: string) =>
    folders.filter((folder) => folder.parentId === id);
  const rowClass = (active: boolean) =>
    cn(
      "flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-[13px] outline-none transition-colors hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-ring",
      active && "bg-(--bg-selected) font-medium text-(--text-strong)",
    );
  const folderRow = (folder: LibraryFolder, depth: number): ReactNode => (
    <div key={folder.id}>
      <div
        className={cn("group/folder flex items-center", depth > 0 && "pl-3")}
      >
        <button
          aria-current={scope.kind === "folder" && scope.id === folder.id}
          className={rowClass(
            scope.kind === "folder" && scope.id === folder.id,
          )}
          data-testid={`library-folder-${folder.id}`}
          onClick={() => onPickFolder(folder)}
          type="button"
        >
          <IconFolder aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{folder.name}</span>
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
            {folder.fileCount}
          </span>
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={t("Folder actions: {{name}}", {
                  name: folder.name,
                })}
                className="size-7 shrink-0 text-muted-foreground opacity-100 md:opacity-0 md:group-hover/folder:opacity-100 md:focus-visible:opacity-100"
                size="icon-sm"
                type="button"
                variant="ghost"
              />
            }
          >
            <IconDots aria-hidden="true" className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44 p-1">
            <DropdownMenuItem onClick={() => onRenameFolder(folder)}>
              {t("Rename")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onMoveFolder(folder)}>
              {t("Move folder")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => onDeleteFolder(folder)}
              variant="destructive"
            >
              {t("Delete")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {children(folder.id).map((child) => folderRow(child, depth + 1))}
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      {withSearch ? (
        <div>
          <div className="relative block">
            <IconSearch
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              aria-label={t("Search the library")}
              className="pl-8"
              data-testid="library-search"
              onChange={(event) => onSearch(event.target.value)}
              placeholder={t("Search the library")}
              value={search}
            />
          </div>
        </div>
      ) : null}
      <div className="flex flex-col gap-0.5">
        <button
          aria-current={scope.kind === "all"}
          className={rowClass(scope.kind === "all")}
          onClick={() => onScope({ kind: "all" })}
          type="button"
        >
          <IconFile aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t("All files")}</span>
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
            {count(counts.length)}
          </span>
        </button>
        <button
          aria-current={scope.kind === "recent"}
          className={rowClass(scope.kind === "recent")}
          onClick={() => onScope({ kind: "recent" })}
          type="button"
        >
          <IconClock aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t("Recent")}</span>
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
            {count(recent)}
          </span>
        </button>
        <button
          aria-current={scope.kind === "root"}
          className={rowClass(scope.kind === "root")}
          onClick={() => onScope({ kind: "root" })}
          type="button"
        >
          <IconFolders aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t("Out of folders")}</span>
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
            {count(root)}
          </span>
        </button>
      </div>

      {withAgents ? (
        <div>
          <p className="flex h-9 items-center gap-1.5 px-2.5 font-medium text-muted-foreground text-xs">
            <IconUsers aria-hidden="true" className="size-3.5" />
            {t("Agents")}
          </p>
          <div className="flex flex-col gap-0.5">
            {agents.map((agent) => (
              <button
                aria-current={scope.kind === "agent" && scope.id === agent.id}
                className={rowClass(
                  scope.kind === "agent" && scope.id === agent.id,
                )}
                data-testid={`library-agent-${agent.id}`}
                key={agent.id}
                onClick={() => onPickAgent(agent)}
                type="button"
              >
                <AgentFace
                  imageUrl={agent.avatarImageUrl}
                  name={agent.name}
                  seed={agent.avatarSeed}
                  size={24}
                />
                <span className="min-w-0 flex-1 truncate">{agent.name}</span>
                <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                  {count(
                    counts.filter((file) => file.sender.agentId === agent.id)
                      .length,
                  )}
                </span>
              </button>
            ))}
          </div>
          <button
            className="mt-1 flex h-9 items-center gap-1.5 rounded-md px-2.5 text-left text-muted-foreground text-sm hover:bg-muted/70 hover:text-foreground"
            onClick={onAllAgents}
            type="button"
          >
            {t("All {{count}} agents", { count: agents.length })}
          </button>
        </div>
      ) : null}

      <div className="min-h-0">
        <div className="flex h-8 items-center justify-between pr-1 pl-2">
          <p className="font-medium text-muted-foreground text-xs">
            {t("Folders")}
          </p>
          <button
            aria-label={t("New folder")}
            className="grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={onNewFolder}
            type="button"
          >
            <IconFolderPlus aria-hidden="true" className="size-4" />
          </button>
        </div>
        <div className="flex flex-col gap-0.5">
          {roots.length === 0 ? (
            <p className="px-2.5 py-1.5 text-muted-foreground text-sm">
              {t("No folders yet.")}
            </p>
          ) : (
            roots.map((folder) => folderRow(folder, 0))
          )}
        </div>
      </div>
    </div>
  );
}

type FileMenuProps = {
  folders: readonly LibraryFolder[];
  onMove: (
    file: LibraryFile,
    folder: { id: string; name: string } | null,
  ) => void;
  onNewFolder: (file: LibraryFile) => void;
};

/** The "…" on a card or a row: the same four items everywhere (Figma 157:337509). */
function FileActions({
  className,
  file,
  folders,
  onMove,
  onNewFolder,
  onOpen,
  triggerClassName,
}: FileMenuProps & {
  className?: string;
  file: LibraryFile;
  onOpen: (file: LibraryFile) => void;
  triggerClassName?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className={className}>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={t("File actions: {{name}}", { name: file.name })}
              className={triggerClassName}
              size="icon-sm"
              type="button"
              variant="ghost"
            />
          }
        >
          <IconDots aria-hidden="true" className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56 p-1">
          <LibraryFileMenuItems
            file={file}
            folders={folders}
            onMove={(folder) => onMove(file, folder)}
            onNewFolder={() => onNewFolder(file)}
            onOpen={() => onOpen(file)}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function LibraryCard({
  agentPicture,
  agentSeed,
  file,
  onOpen,
  selected,
  ...menu
}: FileMenuProps & {
  /** The Bot's own picture, when it has one (#376, D03). */
  agentPicture?: string | null;
  /** The agent's own face seed, so the caption and the sidebar draw the same Bot. */
  agentSeed?: string;
  file: LibraryFile;
  onOpen: (file: LibraryFile) => void;
  /** The file open in the column: a dark edge, as Figma 160:370922 draws it. */
  selected: boolean;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <div
      className={cn(
        "group/card relative min-w-0 rounded-[10px] border border-border bg-card p-2 transition-colors hover:border-(--border-strong)",
        selected &&
          "border-(--text-strong) shadow-[0_0_0_0.5px_var(--text-strong)] hover:border-(--text-strong)",
      )}
      data-testid={`library-file-${file.id}`}
    >
      <button
        aria-pressed={selected}
        className="w-full text-left outline-none"
        onClick={() => onOpen(file)}
        type="button"
      >
        {/* Figma 150:328747: the preview on a soft ground, the type as a tinted tag at its corner. */}
        <span className="relative block aspect-[16/10] overflow-hidden rounded-md bg-(--bg-muted)">
          <LibraryThumbnail
            file={file}
            imageFailed={failed}
            onImageError={() => setFailed(true)}
          />
          <FileTypeTag
            badge={badgeOf(file)}
            className="absolute top-2 left-2 [&[data-tone=neutral]]:bg-card"
            tone={badgeTone(badgeOf(file))}
          />
        </span>
        <span
          className="mt-2 block truncate px-0.5 font-medium text-(--text-strong) text-[13px] leading-5"
          title={file.name}
        >
          {file.name}
        </span>
        <span className="mt-0.5 mb-0.5 flex min-w-0 items-center gap-1.5 px-0.5 text-muted-foreground text-[12px] leading-4">
          {file.sender.agentId ? (
            <AgentFace
              imageUrl={agentPicture ?? undefined}
              name={file.sender.name}
              seed={agentSeed ?? file.sender.agentId}
              size={16}
            />
          ) : null}
          <span className="truncate">
            {file.sender.name} · {relativeTime(file.lastSeenAt)}
          </span>
        </span>
      </button>
      <FileActions
        {...menu}
        className="absolute top-5 right-5 opacity-100 transition-opacity md:opacity-0 md:group-hover/card:opacity-100 md:focus-within:opacity-100 md:has-[[data-popup-open]]:opacity-100"
        file={file}
        onOpen={onOpen}
        triggerClassName="bg-background/90 text-foreground shadow-sm backdrop-blur hover:bg-background"
      />
    </div>
  );
}

/**
 * The list view (Figma 157:334940): Name with its tag, Agent, Conversation, Size and Received, a
 * 32 px head and 44 px rows on hairlines.
 */
function LibraryList({
  agentPictures,
  agentSeeds,
  files,
  onOpen,
  selectedId,
  ...menu
}: FileMenuProps & {
  agentPictures: ReadonlyMap<string, string | null | undefined>;
  agentSeeds: ReadonlyMap<string, string>;
  files: readonly LibraryFile[];
  onOpen: (file: LibraryFile) => void;
  selectedId: string | null;
}) {
  const { t, i18n } = useTranslation();
  const head =
    "flex h-5 shrink-0 items-center font-medium text-[12px] text-muted-foreground";
  return (
    <div className="flex flex-col" data-testid="library-list">
      <div className="flex h-8 items-center gap-3 border-border border-b px-2">
        <span className="min-w-0 flex-1 font-medium text-[12px] text-muted-foreground">
          {t("Name")}
        </span>
        <span className={cn(head, "w-[140px] max-lg:hidden")}>
          {t("Agent")}
        </span>
        <span className={cn(head, "w-[170px] max-xl:hidden")}>
          {t("Conversation")}
        </span>
        <span className={cn(head, "w-20")}>{t("Size")}</span>
        <span className={cn(head, "w-[110px] gap-2")}>
          {t("Received")}
          <span aria-hidden="true">↓</span>
        </span>
        <span aria-hidden="true" className="w-7 shrink-0" />
      </div>
      {files.map((file) => {
        const badge = badgeOf(file);
        const conversation =
          file.conversation?.title ?? file.conversations[0]?.title ?? "";
        return (
          <div
            className={cn(
              "group/row flex h-11 cursor-default items-center gap-3 border-border border-b px-2 transition-colors hover:bg-(--bg-hover)",
              selectedId === file.id && "bg-(--bg-selected)",
            )}
            data-testid={`library-row-${file.id}`}
            key={file.id}
          >
            <button
              className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:underline"
              onClick={() => onOpen(file)}
              type="button"
            >
              <FileTypeTag
                badge={badge}
                className="w-11 justify-center tracking-[0.4px]"
                tone={badgeTone(badge)}
              />
              <span
                className="min-w-0 flex-1 truncate font-medium text-(--text-strong) text-[13px]"
                title={file.name}
              >
                {file.name}
              </span>
            </button>
            <span className="flex h-5 w-[140px] shrink-0 items-center gap-2 overflow-hidden text-[13px] text-foreground max-lg:hidden">
              {file.sender.agentId ? (
                <AgentFace
                  imageUrl={agentPictures.get(file.sender.agentId) ?? undefined}
                  name={file.sender.name}
                  seed={
                    agentSeeds.get(file.sender.agentId) ?? file.sender.agentId
                  }
                  size={18}
                />
              ) : null}
              <span className="truncate">{file.sender.name}</span>
            </span>
            <span
              className="w-[170px] shrink-0 truncate text-[13px] text-foreground max-xl:hidden"
              title={conversation}
            >
              {conversation}
            </span>
            <span className="w-20 shrink-0 text-[13px] text-foreground tabular-nums">
              {formatFileSize(file.size, i18n.language)}
            </span>
            <span className="w-[110px] shrink-0 truncate text-[13px] text-foreground tabular-nums">
              {receivedLabel(file.lastSeenAt)}
            </span>
            <FileActions
              {...menu}
              className="w-7 shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover/row:opacity-100 has-[[data-popup-open]]:opacity-100"
              file={file}
              onOpen={onOpen}
            />
          </div>
        );
      })}
    </div>
  );
}

/**
 * The library's empty states (Figma 157:342088, 157:343077, 157:344066): a 48 px round icon, a
 * 16 px title and one line, centred in the grid's place, with no frame around them.
 */
function LibraryEmpty({
  action,
  children,
  title,
}: {
  action?: ReactNode;
  children: ReactNode;
  title: string;
}) {
  return (
    <div
      className="flex min-h-[420px] flex-1 flex-col items-center justify-center gap-4 px-8 pt-7 pb-[120px] text-center max-md:pb-16"
      data-testid="library-empty"
    >
      <span className="grid size-12 place-items-center rounded-full bg-(--bg-muted) text-muted-foreground">
        <IconFolder aria-hidden="true" className="size-5" />
      </span>
      <div className="flex w-full max-w-[614px] flex-col gap-1">
        <p className="font-semibold text-(--text-strong) text-[16px] leading-[19px]">
          {title}
        </p>
        <p className="text-[13px] text-muted-foreground leading-4 [text-wrap:balance]">
          {children}
        </p>
      </div>
      {action}
    </div>
  );
}

const VIEW_KEY = "turno.library.view";

function storedView(): "grid" | "list" {
  try {
    return globalThis.localStorage?.getItem(VIEW_KEY) === "list"
      ? "list"
      : "grid";
  } catch {
    return "grid";
  }
}

/** "No images from Iris in All files." — what the filters asked for, and where (Figma 157:344066). */
function noMatchLine(
  t: TFunction,
  tab: TypeTab,
  agent: string,
  where: string,
  q: string,
): string {
  const what = {
    all: t("No files"),
    images: t("No images"),
    documents: t("No documents"),
    code: t("No code files"),
    media: t("No media"),
    other: t("No other files"),
  }[tab];
  const from = agent ? ` ${t("from {{agent}}", { agent })}` : "";
  const matching = q ? ` ${t("matching “{{q}}”", { q })}` : "";
  return `${what}${from}${matching} ${t("in {{where}}.", { where })}`;
}

export function LibraryPage({
  initialFileId,
  initialQuery,
  onClearInitialFile,
}: {
  initialFileId?: string;
  initialQuery?: string;
  onClearInitialFile?: () => void;
} = {}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState(initialQuery ?? "");
  const [q, setQ] = useState(initialQuery?.trim() ?? "");
  const [scope, setScope] = useState<Scope>({ kind: "all" });
  const [agentId, setAgentId] = useState<string | null>(null);
  const [tab, setTab] = useState<TypeTab>("all");
  const [view, setViewState] = useState<"grid" | "list">(storedView);
  const [preview, setPreview] = useState<LibraryFile | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [folderDialog, setFolderDialog] = useState<
    | { mode: "create"; parentId: string | null; moveFile?: LibraryFile }
    | { mode: "rename"; folder: LibraryFolder }
    | null
  >(null);
  const [movingFolder, setMovingFolder] = useState<LibraryFolder | null>(null);
  const [deletingFolder, setDeletingFolder] = useState<LibraryFolder | null>(
    null,
  );
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { moveTo } = useLibraryFileMove();

  useEffect(
    () => () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    },
    [],
  );

  const setView = (next: "grid" | "list") => {
    setViewState(next);
    try {
      globalThis.localStorage?.setItem(VIEW_KEY, next);
    } catch {
      // A private window keeps the choice for this visit only.
    }
  };

  const onSearch = (value: string) => {
    setSearch(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => setQ(value.trim()), 250);
  };

  // The rail picks where (a list or a folder); the Agent chip narrows it to one sender.
  const filter = useMemo(
    () => ({
      ...scopeFilter(scope, q),
      ...(agentId && scope.kind !== "agent" ? { agentId } : {}),
    }),
    [agentId, q, scope],
  );
  const counts = useQuery(libraryCountsQueryOptions({ ...(q ? { q } : {}) }));
  const pages = useInfiniteQuery(libraryPageQueryOptions(filter));
  const folders = useQuery(libraryFoldersQueryOptions());
  const agents = useQuery(agentListQueryOptions());

  const allFiles = (pages.data?.pages ?? []).flatMap(
    (page) => page?.files ?? [],
  );
  useEffect(() => {
    if (initialQuery === undefined) return;
    if (searchTimer.current) clearTimeout(searchTimer.current);
    setSearch(initialQuery);
    setQ(initialQuery.trim());
  }, [initialQuery]);

  const appliedInitialFile = useRef<string | null>(null);
  useEffect(() => {
    if (!initialFileId) {
      appliedInitialFile.current = null;
      return;
    }
    if (appliedInitialFile.current === initialFileId) return;
    const matched = allFiles.find((file) => file.id === initialFileId);
    if (matched) {
      appliedInitialFile.current = initialFileId;
      setPreview(matched);
    }
  }, [allFiles, initialFileId]);
  const agentSeeds = useMemo(
    () =>
      new Map((agents.data ?? []).map((agent) => [agent.id, agent.avatarSeed])),
    [agents.data],
  );
  // The picture a person added to a Bot, so the caption and the sidebar draw the same face it
  // does everywhere else (#376, D03).
  const agentPictures = useMemo(
    () =>
      new Map(
        (agents.data ?? []).map((agent) => [agent.id, agent.avatarImageUrl]),
      ),
    [agents.data],
  );
  const visible = allFiles.filter(
    (file) => tab === "all" || groupOf(file.kind) === tab,
  );
  const countFiles = counts.data?.files ?? [];
  const countMore = counts.data?.nextCursor != null;
  const typeCount = (id: TypeTab) =>
    countFiles.filter((file) => id === "all" || groupOf(file.kind) === id)
      .length;
  // The open file follows the list, so a move shows its new folder at once.
  const openFile = preview
    ? (allFiles.find((file) => file.id === preview.id) ?? preview)
    : null;
  const columnOpen = openFile !== null;

  const chooseScope = (next: Scope) => {
    setScope(next);
    if (next.kind === "agent") setAgentId(null);
    setFiltersOpen(false);
  };
  const clearFilters = () => {
    setTab("all");
    setAgentId(null);
    setScope({ kind: "all" });
    onSearch("");
  };
  const openFolderDialog = (parentId: string | null) =>
    setFolderDialog({ mode: "create", parentId });
  const agentName = (id: string | null) =>
    id ? (agents.data?.find((agent) => agent.id === id)?.name ?? "") : "";
  const activeAgent = scope.kind === "agent" ? scope.id : agentId;
  const scopeName =
    scope.kind === "folder"
      ? (folders.data?.find((folder) => folder.id === scope.id)?.name ?? "")
      : scope.kind === "agent"
        ? agentName(scope.id)
        : scope.kind === "recent"
          ? t("Recent")
          : scope.kind === "root"
            ? t("Out of folders")
            : "";
  const scopeTitle = scope.kind === "all" ? t("All files") : scopeName;
  const filtered = tab !== "all" || Boolean(q) || agentId !== null;
  const menu = {
    folders: folders.data ?? [],
    onMove: moveTo,
    onNewFolder: (file: LibraryFile) =>
      setFolderDialog({ mode: "create", parentId: null, moveFile: file }),
  };

  const railFor = (desktop: boolean) => (
    <LibraryRail
      agents={agents.data ?? []}
      counts={countFiles}
      countsMore={countMore}
      folders={folders.data ?? []}
      onAllAgents={() => chooseScope({ kind: "all" })}
      onDeleteFolder={(folder) => {
        setFiltersOpen(false);
        setDeletingFolder(folder);
      }}
      onMoveFolder={(folder) => {
        setFiltersOpen(false);
        setMovingFolder(folder);
      }}
      onNewFolder={() =>
        openFolderDialog(scope.kind === "folder" ? scope.id : null)
      }
      onPickAgent={(agent) => chooseScope({ kind: "agent", id: agent.id })}
      onPickFolder={(folder) => chooseScope({ kind: "folder", id: folder.id })}
      onRenameFolder={(folder) => {
        setFiltersOpen(false);
        setFolderDialog({ mode: "rename", folder });
      }}
      onScope={chooseScope}
      onSearch={onSearch}
      scope={scope}
      search={search}
      withAgents={!desktop}
      withSearch={!desktop}
    />
  );

  const typeOptions = TYPE_TABS.map((item) => ({
    id: item.id,
    label: t(item.label),
    ...(counts.data ? { count: typeCount(item.id) } : {}),
  }));
  const tabLabel = t(TYPE_TABS.find((item) => item.id === tab)?.label ?? "All");

  // The phone's pills (Figma 157:345055): All, one more type that fits, and Filters for the rest.
  const second: TypeTab =
    tab !== "all"
      ? tab
      : (TYPE_TABS.filter((item) => item.id !== "all")
          .map((item) => item.id)
          .sort((x, y) => typeCount(y) - typeCount(x))[0] ?? "images");
  const pill = (id: TypeTab) => {
    const active = tab === id;
    return (
      <button
        aria-pressed={active}
        className={cn(
          "flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-2xl px-3",
          active
            ? "bg-primary text-primary-foreground"
            : "border border-border bg-card",
        )}
        key={id}
        onClick={() => setTab(active && id !== "all" ? "all" : id)}
        type="button"
      >
        <span
          className={cn(
            "font-medium text-[13px]",
            !active && "text-(--text-strong)",
          )}
        >
          {t(TYPE_TABS.find((item) => item.id === id)?.label ?? "All")}
        </span>
        {counts.data ? (
          <span
            className={cn(
              "text-[12px] tabular-nums",
              !active && "text-muted-foreground",
            )}
          >
            {typeCount(id)}
          </span>
        ) : null}
      </button>
    );
  };

  const empty =
    countFiles.length === 0 && !q && !counts.isPending ? (
      <LibraryEmpty title={t("No files yet")}>
        {t(
          "Everything an agent sends in a conversation is kept here, with who sent it and where it came from.",
        )}
      </LibraryEmpty>
    ) : filtered ? (
      <LibraryEmpty
        action={
          <Button
            onClick={clearFilters}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("Clear filters")}
          </Button>
        }
        title={t("Nothing with these filters")}
      >
        {noMatchLine(t, tab, agentName(agentId), scopeTitle, q)}
      </LibraryEmpty>
    ) : scope.kind === "folder" ? (
      <LibraryEmpty title={t("This folder is empty")}>
        {t("In a file's menu, use Move to folder to bring it here.")}
      </LibraryEmpty>
    ) : (
      <LibraryEmpty
        action={
          scope.kind !== "all" ? (
            <Button
              onClick={clearFilters}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("Show all files")}
            </Button>
          ) : undefined
        }
        title={t("Nothing here")}
      >
        {t("No files in {{where}}.", { where: scopeTitle })}
      </LibraryEmpty>
    );

  return (
    <>
      <LibraryPreviewPanel
        agentPicture={
          openFile?.sender.agentId
            ? agentPictures.get(openFile.sender.agentId)
            : undefined
        }
        agentSeed={
          openFile?.sender.agentId
            ? agentSeeds.get(openFile.sender.agentId)
            : undefined
        }
        file={openFile}
        folders={folders.data ?? []}
        onClose={() => {
          setPreview(null);
          appliedInitialFile.current = null;
          onClearInitialFile?.();
        }}
        onMove={moveTo}
        onNewFolder={menu.onNewFolder}
      >
        <PageShell
          action={
            <Button
              aria-label={columnOpen ? t("New folder") : undefined}
              className={cn(columnOpen && "w-10 px-0")}
              onClick={() =>
                openFolderDialog(scope.kind === "folder" ? scope.id : null)
              }
              size="sm"
              title={columnOpen ? t("New folder") : undefined}
              type="button"
              variant="outline"
            >
              <IconPlus aria-hidden="true" />
              {columnOpen ? null : t("New folder")}
            </Button>
          }
          description={t(
            "Every file your agents sent or received, in one place.",
          )}
          flush
          phoneAction={{
            label: t("New folder"),
            onClick: () =>
              openFolderDialog(scope.kind === "folder" ? scope.id : null),
          }}
          title={t("Library")}
          titleIcon={icons.workspace.folder}
          toolbar={
            <>
              <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto [scrollbar-width:none] md:hidden [&::-webkit-scrollbar]:hidden">
                {pill("all")}
                {pill(second)}
                <button
                  className={cn(
                    "flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-2xl border border-border bg-card px-3",
                    (scope.kind !== "all" || agentId || q) &&
                      "border-(--status-info) bg-(--status-info)/10",
                  )}
                  onClick={() => setFiltersOpen(true)}
                  type="button"
                >
                  <IconAdjustmentsHorizontal
                    aria-hidden="true"
                    className="size-4"
                  />
                  <span className="font-medium text-(--text-strong) text-[13px]">
                    {t("Filters")}
                  </span>
                </button>
              </div>
              <InputGroup
                className={cn(
                  "h-8 shrink-0 border-border bg-card shadow-none max-md:hidden",
                  columnOpen ? "w-[294px] max-xl:w-48" : "w-60",
                )}
              >
                <InputGroupAddon>
                  <IconSearch aria-hidden="true" className="size-4" />
                </InputGroupAddon>
                <InputGroupInput
                  aria-label={t("Search the library")}
                  data-testid="library-search"
                  onChange={(event) => onSearch(event.target.value)}
                  placeholder={t("Search the library")}
                  value={search}
                />
              </InputGroup>
              {/*
                With the file column open the six types fold into one "Type: All" chip, as
                Figma 160:370922 draws the narrower bar.
              */}
              {columnOpen ? (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <FilterChip
                        aria-label={t("File types")}
                        className={cn(
                          "h-8 shrink-0 max-md:hidden",
                          tab !== "all" &&
                            "border-(--status-info) bg-(--status-info)/10 hover:bg-(--status-info)/15",
                        )}
                        type="button"
                      >
                        <IconFilter aria-hidden="true" className="size-3.5" />
                        {t("Type: {{type}}", { type: tabLabel })}
                        <IconChevronDown
                          aria-hidden="true"
                          className="size-3.5"
                        />
                      </FilterChip>
                    }
                  />
                  <DropdownMenuContent align="start" className="min-w-44">
                    <DropdownMenuRadioGroup
                      onValueChange={(value) => setTab(value as TypeTab)}
                      value={tab}
                    >
                      {typeOptions.map((item) => (
                        <DropdownMenuRadioItem key={item.id} value={item.id}>
                          <span className="flex-1">{item.label}</span>
                          {"count" in item ? (
                            <span className="text-muted-foreground text-xs tabular-nums">
                              {item.count}
                            </span>
                          ) : null}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : (
                <div className="min-w-0 overflow-x-auto [scrollbar-width:none] max-md:hidden [&::-webkit-scrollbar]:hidden">
                  <SegmentedControl
                    aria-label={t("File types")}
                    className="shrink-0"
                    onValueChange={setTab}
                    options={typeOptions}
                    value={tab}
                  />
                </div>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <FilterChip
                      aria-label={t("Filter by agent")}
                      className={cn(
                        "h-8 shrink-0 max-md:hidden",
                        activeAgent &&
                          "border-(--status-info) bg-(--status-info)/10 hover:bg-(--status-info)/15",
                      )}
                      type="button"
                    >
                      <IconRobot aria-hidden="true" className="size-3.5" />
                      {activeAgent
                        ? t("Agent: {{name}}", { name: agentName(activeAgent) })
                        : t("Agent")}
                      <IconChevronDown
                        aria-hidden="true"
                        className="size-3.5"
                      />
                    </FilterChip>
                  }
                />
                <DropdownMenuContent align="start" className="min-w-48">
                  <DropdownMenuRadioGroup
                    onValueChange={(value) => {
                      if (scope.kind === "agent") setScope({ kind: "all" });
                      setAgentId(value === "" ? null : String(value));
                    }}
                    value={activeAgent ?? ""}
                  >
                    <DropdownMenuRadioItem value="">
                      {t("All agents")}
                    </DropdownMenuRadioItem>
                    {(agents.data ?? []).map((agent) => (
                      <DropdownMenuRadioItem
                        className="gap-2"
                        key={agent.id}
                        value={agent.id}
                      >
                        <AgentFace
                          imageUrl={agent.avatarImageUrl}
                          name={agent.name}
                          seed={agent.avatarSeed}
                          size={18}
                        />
                        {agent.name}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <span aria-hidden="true" className="flex-1 max-md:hidden" />
              {/* Grid or list (Figma 157:334940): two 28×26 icons on the muted track. */}
              {/* biome-ignore lint/a11y/useSemanticElements: a toolbar toggle pair, as SegmentedControl draws it; a <fieldset> is a form control. */}
              <div
                aria-label={t("View")}
                className="flex h-8 shrink-0 items-center gap-[2px] rounded-md bg-(--bg-muted) p-[3px] max-md:hidden"
                role="group"
              >
                {(
                  [
                    ["grid", t("Grid"), IconLayoutGrid],
                    ["list", t("List"), IconList],
                  ] as const
                ).map(([id, label, ViewIcon]) => (
                  <button
                    aria-label={label}
                    aria-pressed={view === id}
                    className={cn(
                      "grid h-[26px] w-7 place-items-center rounded-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-(--border-focus)",
                      view === id
                        ? "bg-(--segment-active) text-(--segment-active-ink) shadow-card"
                        : "text-(--text-muted) hover:text-(--text-strong)",
                    )}
                    key={id}
                    onClick={() => setView(id)}
                    title={label}
                    type="button"
                  >
                    <ViewIcon aria-hidden="true" className="size-4" />
                  </button>
                ))}
              </div>
            </>
          }
          width="full"
        >
          {/*
            Figma 150:328747: the smart lists and the folders in a 200 px column with a hairline,
            the files beside it under "Todos os arquivos 48 · Mais recentes primeiro".
          */}
          <div className="flex min-h-0 flex-1">
            <aside className="hidden w-[200px] shrink-0 overflow-y-auto border-border border-r px-2 py-2 md:block">
              {railFor(true)}
            </aside>
            <div className="flex min-w-0 flex-1 flex-col overflow-y-auto px-4 pt-2 pb-6 [&>*]:shrink-0">
              <div
                className="mb-3 flex h-7 items-center gap-2"
                data-testid="library-scope"
              >
                <h2 className="min-w-0 truncate font-semibold text-(--text-strong) text-[13px] leading-5">
                  {scopeTitle}
                </h2>
                {pages.data ? (
                  <span className="text-[13px] text-muted-foreground tabular-nums">
                    {countLabel(visible.length, pages.hasNextPage)}
                  </span>
                ) : null}
                {scope.kind !== "all" ? (
                  <button
                    className="shrink-0 text-muted-foreground text-xs underline-offset-2 hover:text-foreground hover:underline"
                    onClick={() => setScope({ kind: "all" })}
                    type="button"
                  >
                    {t("Clear")}
                  </button>
                ) : null}
                <span className="ml-auto shrink-0 text-[12px] text-muted-foreground max-sm:hidden">
                  {t("Most recent first")}
                </span>
              </div>
              {pages.isPending ? (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                  {["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].map(
                    (key) => (
                      <Skeleton
                        className="aspect-[4/3] w-full rounded-xl"
                        key={key}
                      />
                    ),
                  )}
                </div>
              ) : pages.error ? (
                <p className="text-destructive text-sm" role="alert">
                  {pages.error.message}
                </p>
              ) : visible.length === 0 && !pages.hasNextPage ? (
                empty
              ) : (
                <>
                  {view === "list" ? (
                    <div className="max-md:hidden">
                      <LibraryList
                        {...menu}
                        agentPictures={agentPictures}
                        agentSeeds={agentSeeds}
                        files={visible}
                        onOpen={setPreview}
                        selectedId={openFile?.id ?? null}
                      />
                    </div>
                  ) : null}
                  <div
                    className={cn(
                      "grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4",
                      columnOpen && "md:grid-cols-2 lg:grid-cols-2",
                      view === "list" && "md:hidden",
                    )}
                  >
                    {visible.map((file) => (
                      <LibraryCard
                        {...menu}
                        agentPicture={
                          file.sender.agentId
                            ? agentPictures.get(file.sender.agentId)
                            : undefined
                        }
                        agentSeed={
                          file.sender.agentId
                            ? agentSeeds.get(file.sender.agentId)
                            : undefined
                        }
                        file={file}
                        key={file.id}
                        onOpen={setPreview}
                        selected={openFile?.id === file.id}
                      />
                    ))}
                  </div>
                  {pages.hasNextPage ? (
                    <div className="mt-6 flex justify-center">
                      <Button
                        disabled={pages.isFetchingNextPage}
                        onClick={() => void pages.fetchNextPage()}
                        type="button"
                        variant="outline"
                      >
                        {pages.isFetchingNextPage
                          ? t("Loading…")
                          : t("Load more")}
                      </Button>
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </div>
        </PageShell>
      </LibraryPreviewPanel>
      <Sheet onOpenChange={setFiltersOpen} open={filtersOpen}>
        <SheetContent className="w-[min(20rem,85vw)] p-0" side="left">
          <SheetHeader className="border-b border-border px-4 py-3">
            <SheetTitle>{t("Filters")}</SheetTitle>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
            <div className="flex flex-wrap gap-1.5">
              {TYPE_TABS.map((item) => pill(item.id))}
            </div>
            {railFor(false)}
          </div>
        </SheetContent>
      </Sheet>
      {folderDialog ? (
        <FolderNameDialog
          folder={folderDialog.mode === "rename" ? folderDialog.folder : null}
          key={
            folderDialog.mode === "rename"
              ? `rename-${folderDialog.folder.id}`
              : "create"
          }
          onClose={() => setFolderDialog(null)}
          onCreated={
            folderDialog.mode === "create" && folderDialog.moveFile
              ? (created) => {
                  const file = folderDialog.moveFile;
                  if (file)
                    moveTo(file, { id: created.id, name: created.name });
                }
              : undefined
          }
          parentId={
            folderDialog.mode === "create" ? folderDialog.parentId : undefined
          }
        />
      ) : null}
      {movingFolder ? (
        <FolderMoveDialog
          folder={movingFolder}
          folders={folders.data ?? []}
          onClose={() => setMovingFolder(null)}
        />
      ) : null}
      {deletingFolder ? (
        <DeleteFolderDialog
          folder={deletingFolder}
          onClose={() => setDeletingFolder(null)}
          onDeleted={() => {
            if (scope.kind === "folder" && scope.id === deletingFolder.id)
              setScope({ kind: "all" });
          }}
        />
      ) : null}
    </>
  );
}
