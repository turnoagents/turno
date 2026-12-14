import { IconFolderPlus, IconPlus } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { PageEmpty, PageShell } from "@/components/layout/page-shell";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { icons } from "@/lib/icons";
import { projectListQueryOptions } from "@/lib/projects/queries";
import { cn } from "@/lib/utils";
import { ProjectIconMark } from "./project-icon";

/**
 * The Projects list under the sidebar's Projects row (Design System v1.1, §1; CEO 20/11).
 *
 * The row itself opens the projects panel. Under it, always visible, the three projects used most
 * recently — 28px subitems indented 34px from the sidebar's edge, folders icon 14, name in one
 * line and the number of conversations — then "See all (N)", which opens the same panel. Never the
 * whole list. The project on screen keeps `bg/selected`.
 */
export function ProjectsNav({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useTranslation();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const enabled = capabilities.data?.projects === true;
  const projects = useQuery({
    ...projectListQueryOptions(),
    enabled,
  });
  if (capabilities.isPending || capabilities.error) return null;
  if (!enabled) return <ProjectSoonCard />;
  if (projects.isPending) return null;
  if (projects.error) {
    return (
      <div className="px-3 py-1.5 text-[12px] leading-relaxed text-(--text-muted)">
        <p>{t("Couldn't load projects.")}</p>
        <button
          className="mt-1 font-medium text-foreground underline-offset-2 hover:underline"
          onClick={() => void projects.refetch()}
          type="button"
        >
          {t("Try again")}
        </button>
      </div>
    );
  }
  const list = projects.data ?? [];
  const recent = [...list]
    .sort((a, b) =>
      (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? ""),
    )
    .slice(0, 3);
  const currentId = pathname.startsWith("/projects/")
    ? pathname.split("/")[2]
    : null;
  const subitem =
    "flex h-7 min-w-0 items-center gap-2 rounded-md pr-2 pl-[26px] text-[12px] outline-none transition-colors hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-(--border-focus)";
  return (
    <div className="grid gap-px" data-testid="ws-projects-nav">
      {recent.map((project) => {
        const current = currentId === project.id;
        return (
          <Link
            aria-current={current ? "page" : undefined}
            className={cn(
              subitem,
              current
                ? "bg-(--bg-selected) font-medium text-(--text-brand)"
                : "text-(--text-default)",
            )}
            key={project.id}
            onClick={onNavigate}
            params={{ projectId: project.id }}
            to="/projects/$projectId"
          >
            <ProjectIconMark
              className={cn(
                "size-3.5 shrink-0",
                current ? "text-(--icon-active)" : "text-(--icon-default)",
              )}
              icon={project.icon}
            />
            <span className="min-w-0 flex-1 truncate">{project.name}</span>
            <span className="shrink-0 text-[11px] tabular-nums text-(--text-muted)">
              <span aria-hidden="true">{project.channelCount}</span>
              <span className="sr-only">
                {t("{{count}} conversation", {
                  count: project.channelCount,
                })}
              </span>
            </span>
          </Link>
        );
      })}
      <Link
        className={cn(subitem, "text-(--text-muted)")}
        onClick={onNavigate}
        to="/projects"
      >
        <span className="min-w-0 flex-1 truncate">
          {t("See all")} ({list.length})
        </span>
      </Link>
    </div>
  );
}

/** The card the second column carried before Projects were served. */
export function ProjectSoonCard({
  onCreate = false,
  onNavigate,
}: {
  onCreate?: boolean;
  onNavigate?: () => void;
}) {
  const { t } = useTranslation();
  const content = (
    <>
      <IconPlus className="mt-0.5 shrink-0 text-(--icon-ink)" size={16} />
      <span className="min-w-0 text-[12px] leading-snug">
        <span className="block">{t("Group agents and chats by project.")}</span>
        <span className="mt-0.5 block text-(--app-faint)">
          {onCreate ? t("Create your first project.") : t("Coming soon.")}
        </span>
      </span>
    </>
  );
  return onCreate ? (
    <Link
      className="mx-1 flex items-start gap-2.5 rounded-[9px] border border-dashed border-(--app-line) px-3 py-3 text-(--app-dot-ink) outline-none hover:bg-(--app-hover) focus-visible:ring-2 focus-visible:ring-ring"
      data-testid="app-projects-empty"
      onClick={onNavigate}
      search={{ new: true }}
      to="/projects"
    >
      {content}
    </Link>
  ) : (
    <div
      className="mx-1 flex items-start gap-2.5 rounded-[9px] border border-dashed border-(--app-line) px-3 py-3 text-(--app-dot-ink)"
      data-testid="app-projects-soon"
    >
      {content}
    </div>
  );
}

/** The page `/projects` shows while the deployment has no Projects server behind the flag. */
export function ProjectsSoonPage() {
  const { t } = useTranslation();
  return (
    <PageShell
      description={t(
        "Group agents and conversations around the work they belong to.",
      )}
      title={t("Projects")}
      titleIcon={icons.navigation.projects}
    >
      <PageEmpty icon={IconFolderPlus} title={t("Projects are coming soon")}>
        {t(
          "Group agents and conversations by project. This arrives with the projects server.",
        )}
      </PageEmpty>
    </PageShell>
  );
}
