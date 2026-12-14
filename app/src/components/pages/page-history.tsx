/** The versions of a page, with the way back to each (Figma Páginas 07, "Histórico de versões"). */
import type { PageDetail } from "@openbot/shared/pages";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { type ReactElement, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { toast } from "@/components/ui/toast";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  pageKeys,
  pageVersionsQueryOptions,
  restorePageVersion,
} from "@/lib/pages";
import { versionAuthor, versionTitle } from "@/lib/pages/present";
import { whenLabel } from "@/lib/when-label";
import { queryClient } from "@/query-client";
import { VersionRows } from "./version-rows";

/** How many versions show before "Show earlier versions". */
const FIRST = 4;

/** The names a version's author is read from: the agents, and who is looking. */
export function usePageAuthors() {
  const agents = useQuery(agentListQueryOptions());
  const me = useQuery(currentUserQueryOptions());
  return useMemo(
    () => ({
      me: me.data?.id,
      agents: new Map((agents.data ?? []).map((each) => [each.id, each.name])),
    }),
    [agents.data, me.data?.id],
  );
}

export function PageHistory({
  page,
  children,
  onOpenChange,
  open,
}: {
  page: PageDetail;
  children?: ReactElement;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const [all, setAll] = useState(false);
  const names = usePageAuthors();
  const versions = useInfiniteQuery({
    ...pageVersionsQueryOptions(page.id),
    enabled: open,
  });
  const restore = useMutation({
    mutationFn: (version: number) => restorePageVersion(page.id, version),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: pageKeys.detail(page.id),
      });
      void queryClient.invalidateQueries({
        queryKey: pageKeys.versions(page.id),
      });
      toast.add({ title: t("Version restored.") });
    },
    onError: (error) =>
      toast.add({
        title:
          error instanceof Error
            ? error.message
            : t("Couldn't restore version."),
        type: "error",
      }),
  });
  const say = (key: string, values?: Record<string, unknown>) =>
    t(key, values ?? {});
  const list = versions.data ?? [];
  const shown = all ? list : list.slice(0, FIRST);

  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      {children ? <PopoverTrigger render={children} /> : null}
      <PopoverContent
        align="end"
        className="w-[380px] max-w-[calc(100vw-24px)] gap-0 rounded-xl border border-(--border-default) bg-(--bg-surface) px-0 py-1.5 shadow-[0_8px_24px_#0000001f] ring-0"
        data-slot="page-versions"
        sideOffset={6}
      >
        <h2 className="px-3.5 pt-2.5 pb-2.5 font-semibold text-(--text-strong) text-[13px] leading-4">
          {t("Version history")}
        </h2>
        {versions.isPending ? (
          <LoadingRows className="px-3.5 pb-2" rows={3} />
        ) : versions.isError && !versions.data ? (
          <div className="px-3.5 pb-2">
            <LoadError
              message={t("Couldn't load versions.")}
              onRetry={() => void versions.refetch()}
              retrying={versions.isFetching}
            />
          </div>
        ) : (
          <ul className="max-h-[min(420px,60vh)] overflow-y-auto px-1.5">
            <VersionRows
              onRestore={(version) => restore.mutate(version)}
              restoring={restore.isPending}
              rows={shown.map((version, index) => ({
                id: version.id,
                version: version.version,
                current: version.version === page.currentVersion,
                title: versionTitle(say, version, list[index + 1]),
                details: [
                  versionAuthor(say, version, names),
                  ...(version.source === "person"
                    ? []
                    : [
                        t("{{amount}} tokens", {
                          amount: new Intl.NumberFormat(i18n.language, {
                            notation:
                              version.tokensUsed >= 1000
                                ? "compact"
                                : "standard",
                            maximumFractionDigits: 1,
                          }).format(version.tokensUsed),
                        }),
                      ]),
                  whenLabel(version.createdAt, i18n.language),
                ].join(" · "),
              }))}
            />
          </ul>
        )}
        {(!all && list.length > FIRST) || versions.hasNextPage ? (
          <button
            className="mx-3.5 my-2 w-fit rounded text-(--status-info) text-[12.5px] leading-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-(--border-focus) disabled:opacity-60 disabled:hover:no-underline"
            disabled={versions.isFetchingNextPage}
            onClick={() => {
              if (all || list.length <= FIRST) void versions.fetchNextPage();
              setAll(true);
            }}
            type="button"
          >
            {t("Show earlier versions")}
          </button>
        ) : null}
        {versions.isFetchNextPageError ? (
          <p
            className="mx-3.5 mb-2 text-(--status-danger) text-[12px] leading-4"
            role="alert"
          >
            {t("Couldn't load versions.")}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
