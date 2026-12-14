/**
 * The header of the canvas panel (Figma Páginas 03): the page's name and whether it is a draft, with
 * "Save to project" for a draft and the version history for a page already kept.
 */
import { IconFileText, IconHistory } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PageHistory } from "@/components/pages/page-history";
import { Button } from "@/components/ui/button";
import { pageDetailQueryOptions } from "@/lib/pages";
import { useCanvasDraft } from "./canvas";

export function CanvasTitle({
  threadId,
  savedPageId,
  isBoard,
}: {
  threadId: string;
  savedPageId: string | null;
  isBoard: boolean;
}) {
  const { t } = useTranslation();
  const draft = useCanvasDraft(threadId);
  const saved = useQuery({
    ...pageDetailQueryOptions(savedPageId ?? ""),
    enabled: Boolean(savedPageId),
  });
  const title = isBoard
    ? t("Board")
    : savedPageId
      ? (saved.data?.title ?? t("Page"))
      : (draft?.title ?? t("Canvas"));
  const state = isBoard
    ? null
    : savedPageId
      ? saved.data && saved.data.status !== "draft"
        ? t("version {{n}}", { n: saved.data.currentVersion })
        : saved.data
          ? t("Draft")
          : null
      : draft
        ? t("Draft")
        : null;
  return (
    <span className="flex min-w-0 items-center gap-2" data-slot="canvas-title">
      <IconFileText
        aria-hidden
        className="size-4 shrink-0 text-(--text-muted)"
      />
      <span
        className="min-w-0 truncate font-semibold text-(--text-strong) text-[13.5px]"
        title={title}
      >
        {title}
      </span>
      {state ? (
        <span className="shrink-0 font-normal text-(--text-muted) text-[12px]">
          {state}
        </span>
      ) : null}
    </span>
  );
}

export function CanvasActions({
  threadId,
  savedPageId,
  onSave,
}: {
  threadId: string;
  savedPageId: string | null;
  onSave: (content: unknown, title: string) => void;
}) {
  const { t } = useTranslation();
  const draft = useCanvasDraft(threadId);
  const [historyOpen, setHistoryOpen] = useState(false);
  const saved = useQuery({
    ...pageDetailQueryOptions(savedPageId ?? ""),
    enabled: Boolean(savedPageId),
  });
  if (savedPageId && !saved.data) return null;
  if (saved.data && saved.data.status !== "draft")
    return (
      <PageHistory
        onOpenChange={setHistoryOpen}
        open={historyOpen}
        page={saved.data}
      >
        <Button
          aria-label={t("Version history")}
          className="data-popup-open:bg-(--bg-selected)"
          size="icon-sm"
          title={t("Version history")}
          type="button"
          variant="ghost"
        >
          <IconHistory className="size-4" />
        </Button>
      </PageHistory>
    );
  const page = saved.data;
  if (!page && !draft) return null;
  return (
    <Button
      className="h-[30px] px-3 text-[13px]"
      disabled={!page && !draft?.ready}
      onClick={() =>
        page
          ? onSave(null, page.title)
          : draft && onSave(draft.content, draft.title ?? t("Page"))
      }
      type="button"
    >
      {t("Save to project")}
    </Button>
  );
}
