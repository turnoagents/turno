/**
 * A saved page on its own screen (Figma Páginas 07): where it lives, its version and who last
 * changed it, the history, and the page itself. On a phone the header is the title and a menu.
 */
import type { PageDetail } from "@openbot/shared/pages";
import {
  IconChevronLeft,
  IconClock,
  IconDots,
  IconHistory,
  IconLink,
  IconMessageCircle,
  IconRefresh,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { toast } from "@/components/ui/toast";
import { pageDetailQueryOptions } from "@/lib/pages";
import { versionAuthor } from "@/lib/pages/present";
import { projectDetailQueryOptions } from "@/lib/projects/queries";
import { whenLabel } from "@/lib/when-label";
import { PageBody } from "./page-body";
import { PageHistory, usePageAuthors } from "./page-history";
import { PageScheduleDialog } from "./page-schedule-dialog";

/** "versão 13 · há 2 min · atualizada por evento". */
export function usePageStatusLine() {
  const { t, i18n } = useTranslation();
  const names = usePageAuthors();
  return (page: PageDetail, short = false) => {
    const last = page.lastVersion;
    const when = whenLabel(last?.updatedAt ?? page.updatedAt, i18n.language);
    const version = t("version {{n}}", { n: page.currentVersion });
    if (short || !last)
      return `${version} · ${t("updated {{when}}", { when, context: "page" })}`;
    const by =
      last.source === "event"
        ? t("updated by event")
        : last.source === "schedule"
          ? t("updated on schedule")
          : last.source === "person" && last.actorId === names.me
            ? t("by you")
            : t("by {{name}}", {
                name: versionAuthor(
                  (key, values) => t(key, values ?? {}),
                  last,
                  names,
                ),
              });
    return `${version} · ${when} · ${by}`;
  };
}

export function PageScreen({
  projectId,
  pageId,
}: {
  projectId: string;
  pageId: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const detail = useQuery(pageDetailQueryOptions(pageId));
  const project = useQuery(projectDetailQueryOptions(projectId));
  const [historyOpen, setHistoryOpen] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const statusLine = usePageStatusLine();
  const page = detail.data;
  const projectName = project.data?.name ?? t("Project");
  const crumb =
    "shrink-0 truncate rounded text-(--text-muted) text-[13px] leading-4 outline-none hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-(--border-focus)";
  const toPages = {
    to: "/projects/$projectId",
    params: { projectId },
    search: { tab: "pages" } as never,
  } as const;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-(--bg-canvas)"
      data-slot="page-screen"
    >
      <header className="flex h-[52px] shrink-0 items-center gap-2 border-(--border-default) border-b px-4 max-sm:h-14 max-sm:border-0 max-sm:pr-4 max-sm:pl-1.5">
        <Button
          aria-label={t("Back")}
          className="size-11 sm:hidden"
          onClick={() => void navigate(toPages)}
          size="icon"
          variant="ghost"
        >
          <IconChevronLeft className="size-5" />
        </Button>
        <nav
          aria-label={t("Page location")}
          className="flex min-w-0 flex-1 items-center gap-1.5"
        >
          <Link
            className={`${crumb} max-w-[220px] max-sm:hidden`}
            params={{ projectId }}
            to="/projects/$projectId"
          >
            {projectName}
          </Link>
          <span
            aria-hidden
            className="text-(--text-faint) text-[13px] max-sm:hidden"
          >
            /
          </span>
          <Link className={`${crumb} max-sm:hidden`} {...toPages}>
            {t("Pages")}
          </Link>
          <span
            aria-hidden
            className="text-(--text-faint) text-[13px] max-sm:hidden"
          >
            /
          </span>
          <h2 className="min-w-0 truncate font-semibold text-(--text-strong) text-[13px] leading-4 max-sm:text-[17px] max-sm:leading-[21px]">
            {page?.title ?? ""}
          </h2>
          {page ? (
            <span
              className="ml-1 min-w-0 truncate text-(--text-muted) text-[12.5px] leading-[15px] max-sm:hidden"
              data-slot="page-status"
            >
              {statusLine(page)}
            </span>
          ) : null}
        </nav>
        {page ? (
          <>
            <PageHistory
              onOpenChange={setHistoryOpen}
              open={historyOpen}
              page={page}
            >
              <Button
                className="h-8 gap-1.5 px-3 text-[13px] data-popup-open:bg-(--bg-selected) max-sm:invisible max-sm:absolute max-sm:right-4"
                type="button"
                variant="outline"
              >
                <IconClock className="size-[15px]" />
                {t("History")}
              </Button>
            </PageHistory>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    aria-label={t("More options")}
                    className="size-8 max-sm:size-11"
                    size="icon"
                    variant="ghost"
                  >
                    <IconDots className="size-4 max-sm:size-5" />
                  </Button>
                }
              />
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuItem
                  className="sm:hidden"
                  onClick={() => setHistoryOpen(true)}
                >
                  <IconHistory />
                  {t("Version history")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setScheduling(true)}>
                  <IconRefresh />
                  {t("Update on a schedule…")}
                </DropdownMenuItem>
                {page.channelId ? (
                  <DropdownMenuItem
                    onClick={() =>
                      void navigate({
                        to: "/channel/$channelId",
                        params: { channelId: page.channelId as string },
                      })
                    }
                  >
                    <IconMessageCircle />
                    {t("Open the conversation")}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(window.location.href);
                      toast.add({ title: t("Link copied") });
                    } catch {
                      toast.add({ title: t("Couldn't copy."), type: "error" });
                    }
                  }}
                >
                  <IconLink />
                  {t("Copy link")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : null}
      </header>
      {page ? (
        <p className="shrink-0 truncate px-4 pb-3 text-(--text-muted) text-[12.5px] leading-[15px] sm:hidden">
          {projectName} · {statusLine(page, true)}
        </p>
      ) : null}
      {detail.isPending ? (
        <LoadingRows className="mx-auto w-full max-w-[800px] pt-8" rows={5} />
      ) : !page ? (
        <div className="mx-auto w-full max-w-[800px] p-6">
          <LoadError
            message={t("Couldn't load this page.")}
            onRetry={() => void detail.refetch()}
            retrying={detail.isFetching}
          />
        </div>
      ) : (
        <PageBody agentId={project.data?.agents[0]?.id} page={page} wide />
      )}
      {page ? (
        <PageScheduleDialog
          agentId={project.data?.agents[0]?.id}
          onOpenChange={setScheduling}
          open={scheduling}
          page={page}
        />
      ) : null}
    </div>
  );
}
