import {
  IconArchive,
  IconBriefcase,
  IconChevronRight,
  IconCode,
  IconConfetti,
  IconDots,
  IconFolder,
  IconFolders,
  IconHeartbeat,
  IconHome,
  IconMessage,
  IconPalette,
  IconPencil,
  IconPigMoney,
  IconPin,
  IconPlane,
  IconPlus,
  IconRobot,
  IconSchool,
  IconSearch,
  IconTrash,
  IconUsers,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import type { ProjectAgent, ProjectSummary } from "@/lib/projects/queries";
import { cn } from "@/lib/utils";
import { ProjectIconMark } from "./project-icon";

const TILE_TONES = [
  "bg-blue-500/12 text-blue-700 dark:bg-blue-400/15 dark:text-blue-300",
  "bg-emerald-500/12 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300",
  "bg-amber-500/12 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300",
  "bg-rose-500/12 text-rose-700 dark:bg-rose-400/15 dark:text-rose-300",
  "bg-slate-500/12 text-slate-700 dark:bg-slate-400/15 dark:text-slate-300",
] as const;

export function projectTileTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return TILE_TONES[Math.abs(hash) % TILE_TONES.length] ?? TILE_TONES[0];
}

function activityLine(project: ProjectSummary): string | null {
  if (!project.lastActivityAt) return null;
  return new Date(project.lastActivityAt).toLocaleDateString();
}

function formatUpdatedLabel(
  iso: string | null,
  t: ReturnType<typeof useTranslation>["t"],
): string {
  if (!iso) return "";
  const date = new Date(iso);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    const time = date.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    return t("Updated {{when}}", {
      when: time,
    });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return t("Updated yesterday");
  }
  const day = date.toLocaleDateString([], { day: "numeric", month: "short" });
  return t("Updated {{when}}", {
    when: day.replace(/\.\.$/, "."),
  });
}

/** One project row on the list page and in the sidebar's own variant. */
export function ProjectRow({
  project,
  onEdit,
  onDelete,
}: {
  project: ProjectSummary;
  onEdit?: (project: ProjectSummary) => void;
  onDelete?: (project: ProjectSummary) => void;
}) {
  const { t } = useTranslation();
  const activity = activityLine(project);
  return (
    <Item
      render={
        <Link
          activeProps={{ className: "bg-accent/40" }}
          params={{ projectId: project.id }}
          to="/projects/$projectId"
        />
      }
      size="sm"
    >
      <ItemMedia variant="icon">
        <ProjectIconMark icon={project.icon} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{project.name}</ItemTitle>
        <ItemDescription>
          {[
            t("{{count}} agent", {
              count: project.agentCount,
              defaultValue:
                project.agentCount === 1
                  ? "{{count}} agent"
                  : "{{count}} agents",
            }),
            t("{{count}} conversation", {
              count: project.channelCount,
              defaultValue:
                project.channelCount === 1
                  ? "{{count}} conversation"
                  : "{{count}} conversations",
            }),
            t("{{count}} file", {
              count: project.fileCount,
              defaultValue:
                project.fileCount === 1 ? "{{count}} file" : "{{count}} files",
            }),
          ].join(" · ")}
          {activity ? ` · ${activity}` : ""}
        </ItemDescription>
      </ItemContent>
      {/*
       * THE ROW IS A LINK, AND THIS BUTTON IS INSIDE IT (#559). The click on "…" bubbled to the
       * anchor and opened the project before the menu could be used, so the settings and the delete
       * were unreachable from the list. The actions stop the click at their own box: the menu's own
       * button still gets it, and the link never does.
       */}
      <ItemActions
        onClick={(event) => {
          // `stopPropagation` alone does not stop the anchor's own activation: the row is a Link,
          // and the browser follows it for a click anywhere inside, menu trigger included.
          event.preventDefault();
          event.stopPropagation();
        }}
        onKeyDown={(event) => event.stopPropagation()}
      >
        {project.canManage && (onEdit || onDelete) ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={t("Project actions for {{name}}", {
                    name: project.name,
                  })}
                  size="icon-sm"
                  variant="ghost"
                />
              }
            >
              <IconDots />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-52">
              {onEdit ? (
                <DropdownMenuItem onClick={() => onEdit(project)}>
                  <IconPencil />
                  {t("Project settings")}
                </DropdownMenuItem>
              ) : null}
              {onDelete ? (
                <DropdownMenuItem
                  onClick={() => onDelete(project)}
                  variant="destructive"
                >
                  <IconTrash />
                  {t("Delete project")}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <IconChevronRight className="size-4 text-muted-foreground" />
        )}
      </ItemActions>
    </Item>
  );
}

export type ProjectCardSummary = ProjectSummary & {
  agents?: ProjectAgent[];
  statusText?: string | null;
  statusTone?: "working" | "waiting" | "neutral";
  shared?: boolean;
};

type ProjectFilter = "all" | "mine" | "shared";

export function ProjectsList({
  projects,
  onEdit,
  onDelete,
  onCreate,
  currentUserId,
}: {
  projects: readonly ProjectCardSummary[];
  onEdit?: (project: ProjectSummary) => void;
  onDelete?: (project: ProjectSummary) => void;
  onCreate?: () => void;
  currentUserId?: string | null;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ProjectFilter>("all");

  const isShared = useCallback(
    (project: ProjectCardSummary) => {
      if (typeof project.shared === "boolean") return project.shared;
      if (currentUserId && project.owner) {
        return project.owner.id !== currentUserId;
      }
      return !project.canManage;
    },
    [currentUserId],
  );

  const counts = useMemo(() => {
    const shared = projects.filter(isShared).length;
    return {
      all: projects.length,
      mine: projects.length - shared,
      shared,
    };
  }, [projects, isShared]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return projects.filter((project) => {
      if (filter === "mine" && isShared(project)) return false;
      if (filter === "shared" && !isShared(project)) return false;
      if (!term) return true;
      return (
        project.name.toLowerCase().includes(term) ||
        project.description.toLowerCase().includes(term)
      );
    });
  }, [projects, filter, query, isShared]);

  return (
    <div className="space-y-4">
      {/* Desktop toolbar (Figma 200:335242) */}
      <div className="hidden flex-wrap items-center justify-between gap-3 sm:flex">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative w-[220px]">
            <IconSearch className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t("Search projects")}
              className="h-8 pl-8 text-[13px]"
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("Search projects")}
              value={query}
            />
          </div>
          <div
            className="inline-flex items-center rounded-lg bg-muted/70 p-0.5 text-[12px]"
            role="tablist"
          >
            {(
              [
                {
                  id: "all",
                  label: t("All"),
                  count: counts.all,
                },
                {
                  id: "mine",
                  label: t("projects.filter.mine", { defaultValue: "Mine" }),
                  count: counts.mine,
                },
                {
                  id: "shared",
                  label: t("Shared with me"),
                  count: counts.shared,
                },
              ] as const
            ).map((tab) => (
              <button
                aria-selected={filter === tab.id}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors",
                  filter === tab.id
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
                key={tab.id}
                onClick={() => setFilter(tab.id)}
                role="tab"
                type="button"
              >
                <span>{tab.label}</span>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {tab.count}
                </span>
              </button>
            ))}
          </div>
        </div>
        {onCreate ? (
          <Button className="h-8" onClick={onCreate} size="sm" type="button">
            <IconPlus className="size-4" />
            {t("New project")}
          </Button>
        ) : null}
      </div>

      {/* Desktop subtitle (Figma 200:335242) */}
      <p className="hidden text-[12.5px] text-muted-foreground sm:block">
        {t(
          "Group agents, conversations and files around a piece of work. Only you and the people you add see the project.",
        )}
      </p>

      {/* Mobile segmented filter (Figma 200:337492) */}
      <div
        className="grid grid-cols-2 rounded-lg bg-muted/70 p-0.5 text-[13px] sm:hidden"
        role="tablist"
      >
        {(
          [
            { id: "all", label: t("All") },
            {
              id: "shared",
              label: t("Shared"),
            },
          ] as const
        ).map((tab) => (
          <button
            aria-selected={
              tab.id === "all" ? filter !== "shared" : filter === "shared"
            }
            className={cn(
              "rounded-md py-1.5 font-medium transition-colors",
              (tab.id === "all" ? filter !== "shared" : filter === "shared")
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground",
            )}
            key={tab.id}
            onClick={() => setFilter(tab.id)}
            role="tab"
            type="button"
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Desktop 3-column card grid (Figma 200:335242) */}
      <div className="hidden grid-cols-1 gap-3.5 sm:grid md:grid-cols-2 lg:grid-cols-3">
        {filtered.map((project, index) => {
          const agents = project.agents ?? [];
          const tone = TILE_TONES[index % TILE_TONES.length] ?? TILE_TONES[0];
          const statusText =
            project.statusText ?? formatUpdatedLabel(project.lastActivityAt, t);
          return (
            <div
              className="group relative flex min-h-[156px] flex-col justify-between rounded-xl border border-(--border-default) bg-card p-4 transition-[border-color,box-shadow] hover:border-border hover:shadow-xs"
              data-project-card={project.id}
              key={project.id}
            >
              <div>
                <div className="flex items-start gap-3">
                  <Link
                    className="flex min-w-0 flex-1 items-start gap-3"
                    params={{ projectId: project.id }}
                    to="/projects/$projectId"
                  >
                    <span
                      className={cn(
                        "grid size-9 shrink-0 place-items-center rounded-[10px]",
                        tone,
                      )}
                    >
                      <ProjectIconMark
                        className="size-[18px]"
                        icon={project.icon}
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold text-[14px] text-foreground leading-5">
                        {project.name}
                      </span>
                      <span className="mt-0.5 block truncate text-[12px] text-muted-foreground leading-4">
                        {project.description ||
                          t(
                            "Group agents and conversations around the work they belong to.",
                          )}
                      </span>
                    </span>
                  </Link>
                  {project.canManage && (onEdit || onDelete) ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            aria-label={t("Project actions for {{name}}", {
                              name: project.name,
                            })}
                            className="size-7 shrink-0 text-muted-foreground"
                            size="icon-sm"
                            variant="ghost"
                          />
                        }
                      >
                        <IconDots className="size-4" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-52">
                        {onEdit ? (
                          <>
                            <DropdownMenuItem onClick={() => onEdit(project)}>
                              <IconPencil className="size-4" />
                              {t("Rename")}
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => onEdit(project)}>
                              <IconPalette className="size-4" />
                              {t("Change icon and color")}
                            </DropdownMenuItem>
                          </>
                        ) : null}
                        <DropdownMenuItem onClick={() => onEdit?.(project)}>
                          <IconPin className="size-4" />
                          {t("Pin to sidebar")}
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => onEdit?.(project)}>
                          <IconArchive className="size-4" />
                          {t("Archive")}
                        </DropdownMenuItem>
                        {onDelete ? (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              onClick={() => onDelete(project)}
                              variant="destructive"
                            >
                              <IconTrash className="size-4" />
                              {t("Delete project")}
                            </DropdownMenuItem>
                          </>
                        ) : null}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </div>

                <Link
                  className="mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted-foreground tabular-nums"
                  params={{ projectId: project.id }}
                  to="/projects/$projectId"
                >
                  <span className="inline-flex items-center gap-1">
                    <IconRobot className="size-3.5" />
                    {t("{{count}} agent", {
                      count: project.agentCount,
                      defaultValue:
                        project.agentCount === 1
                          ? "{{count}} agent"
                          : "{{count}} agents",
                    })}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <IconMessage className="size-3.5" />
                    {t("{{count}} conversation", {
                      count: project.channelCount,
                      defaultValue:
                        project.channelCount === 1
                          ? "{{count}} conversation"
                          : "{{count}} conversations",
                    })}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <IconFolder className="size-3.5" />
                    {t("{{count}} file", {
                      count: project.fileCount,
                      defaultValue:
                        project.fileCount === 1
                          ? "{{count}} file"
                          : "{{count}} files",
                    })}
                  </span>
                </Link>
              </div>

              <Link
                className="mt-3 flex items-center justify-between gap-2 border-(--border-default) border-t pt-2.5"
                params={{ projectId: project.id }}
                to="/projects/$projectId"
              >
                <span className="flex items-center -space-x-1">
                  {agents.slice(0, 4).map((agent) => (
                    <span
                      className="rounded-full ring-2 ring-card"
                      key={agent.id}
                    >
                      <AgentFace
                        imageUrl={agent.avatarImageUrl}
                        name={agent.name}
                        seed={agent.avatarSeed}
                        size={22}
                      />
                    </span>
                  ))}
                </span>
                <span
                  className={cn(
                    "truncate text-[12px] tabular-nums",
                    project.statusTone === "working"
                      ? "font-medium text-blue-600 dark:text-blue-400"
                      : project.statusTone === "waiting"
                        ? "font-medium text-destructive"
                        : "text-muted-foreground",
                  )}
                >
                  {statusText}
                </span>
              </Link>
            </div>
          );
        })}

        {onCreate ? (
          <button
            className="flex min-h-[156px] flex-col items-center justify-center gap-1.5 rounded-xl border border-(--border-default) border-dashed bg-transparent text-muted-foreground transition-colors hover:border-border hover:bg-muted/30 hover:text-foreground"
            onClick={onCreate}
            type="button"
          >
            <IconPlus className="size-5" />
            <span className="font-medium text-[13px]">{t("New project")}</span>
          </button>
        ) : null}
      </div>

      {/* Mobile vertical cards (Figma 200:337492) */}
      <div className="flex flex-col gap-2.5 sm:hidden">
        {filtered.map((project, index) => {
          const agents = project.agents ?? [];
          const tone = TILE_TONES[index % TILE_TONES.length] ?? TILE_TONES[0];
          const statusText =
            project.statusText ?? formatUpdatedLabel(project.lastActivityAt, t);
          return (
            <Link
              className="flex items-center gap-3 rounded-xl border border-(--border-default) bg-card px-3.5 py-3"
              key={project.id}
              params={{ projectId: project.id }}
              to="/projects/$projectId"
            >
              <span
                className={cn(
                  "grid size-10 shrink-0 place-items-center rounded-[10px]",
                  tone,
                )}
              >
                <ProjectIconMark className="size-5" icon={project.icon} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold text-[14px] text-foreground leading-5">
                  {project.name}
                </span>
                <span className="block truncate text-[12px] text-muted-foreground tabular-nums">
                  {t("{{count}} conversation", {
                    count: project.channelCount,
                    defaultValue:
                      project.channelCount === 1
                        ? "{{count}} conversation"
                        : "{{count}} conversations",
                  })}
                  {" · "}
                  {t("{{count}} file", {
                    count: project.fileCount,
                    defaultValue:
                      project.fileCount === 1
                        ? "{{count}} file"
                        : "{{count}} files",
                  })}
                </span>
                {statusText ? (
                  <span
                    className={cn(
                      "block truncate text-[12px] tabular-nums",
                      project.statusTone === "working"
                        ? "font-medium text-blue-600 dark:text-blue-400"
                        : project.statusTone === "waiting"
                          ? "font-medium text-destructive"
                          : "text-muted-foreground",
                    )}
                  >
                    {statusText}
                  </span>
                ) : null}
              </span>
              {agents.length > 0 ? (
                <span className="flex shrink-0 items-center -space-x-1.5">
                  {agents.slice(0, 3).map((agent) => (
                    <span
                      className="rounded-full ring-2 ring-card"
                      key={agent.id}
                    >
                      <AgentFace
                        imageUrl={agent.avatarImageUrl}
                        name={agent.name}
                        seed={agent.avatarSeed}
                        size={22}
                      />
                    </span>
                  ))}
                </span>
              ) : null}
            </Link>
          );
        })}
      </div>
    </div>
  );
}

/** The examples under the empty page (Figma 201:377619): a name and a line to start from. */
const PROJECT_EXAMPLES = [
  { icon: IconUsers, name: "A client", description: "Proposals and files." },
  {
    icon: IconCode,
    name: "An app or site",
    description: "Screens, issues and releases.",
  },
  {
    icon: IconPlane,
    name: "A trip",
    description: "Itinerary, bookings and costs.",
  },
  {
    icon: IconSchool,
    name: "Studies",
    description: "Subjects, notes and exams.",
  },
  { icon: IconHome, name: "The house", description: "Bills and documents." },
  {
    icon: IconPigMoney,
    name: "Personal finances",
    description: "Budget and investments.",
  },
  {
    icon: IconHeartbeat,
    name: "Health and training",
    description: "Appointments, tests and workouts.",
  },
  {
    icon: IconBriefcase,
    name: "Career",
    description: "Openings and interviews.",
  },
  { icon: IconConfetti, name: "An event", description: "Guests and dates." },
] as const;

/**
 * No project yet (Figma 201:377619): the mark in a soft tile, what a project is and who sees it,
 * "Novo projeto", and nine examples that open the same window with a name and a line filled in.
 */
export function ProjectsEmpty({
  onCreate,
}: {
  onCreate?: (initial?: { name: string; description: string }) => void;
}) {
  const { t } = useTranslation();
  return (
    /*
     * THE SAME LANDING AS BUSINESS (CEO, 13/12: "as telas parecem não ter um padrão… todas as abas
     * devem ornar entre si"). This was centred in the leftover height, so it sat lower than
     * Business and moved with the window; now both start at the same 6vh, with the same title,
     * button, grid and cards (`business-page.tsx`, BusinessPreview).
     */
    <div className="mx-auto flex w-full max-w-[780px] flex-col items-center px-2 pt-[6vh] pb-12 text-center sm:px-4">
      <span
        aria-hidden
        className="mb-3 grid size-10 place-items-center rounded-[10px] bg-(--bg-muted) text-(--text-muted)"
      >
        <IconFolders className="size-5" />
      </span>
      <h2 className="font-semibold text-(--text-strong) text-[18px] leading-6">
        {t("No projects yet")}
      </h2>
      <p className="mt-2 max-w-[460px] text-balance text-[13.5px] text-(--text-muted) leading-5">
        {t(
          "Agents, conversations and files together around a piece of work or a plan. Only you and the people you add see them.",
        )}
      </p>
      {onCreate ? (
        <>
          <Button
            className="mt-4 h-9 px-4 text-[13px]"
            onClick={() => onCreate()}
            size="sm"
          >
            <IconPlus />
            {t("New project")}
          </Button>
          <p className="mt-8 mb-3 text-[12.5px] text-(--text-muted)">
            {t("Or start from an example")}
          </p>
          <ul className="grid w-full grid-cols-1 gap-2.5 sm:grid-cols-3">
            {PROJECT_EXAMPLES.map((example) => (
              <li key={example.name}>
                <button
                  className="flex h-full w-full items-center gap-3 rounded-xl border border-(--border-default) bg-(--bg-surface) px-3.5 py-3 text-left transition-colors hover:border-(--border-strong) hover:bg-(--bg-hover)"
                  onClick={() =>
                    onCreate({
                      name: t(example.name),
                      description: t(example.description),
                    })
                  }
                  type="button"
                >
                  <span
                    aria-hidden
                    className="grid size-8 shrink-0 place-items-center rounded-lg bg-(--bg-muted) text-(--text-muted)"
                  >
                    <example.icon className="size-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-(--text-strong) text-[13px] leading-4">
                      {t(example.name)}
                    </span>
                    <span className="mt-0.5 block truncate text-[12px] text-(--text-muted) leading-4">
                      {t(example.description)}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
