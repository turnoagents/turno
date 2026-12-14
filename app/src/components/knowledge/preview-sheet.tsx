import {
  IconDots,
  IconDownload,
  IconMessageCircle,
  IconRefresh,
  IconTrash,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { FilePreviewBody } from "@/components/files/delivered-file-panel";
import { GoogleDriveMark } from "@/components/knowledge/google-drive-mark";
import { PanelProp } from "@/components/layout/detail-panel";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  formatKnowledgeBytes,
  knowledgeDocumentKind,
} from "@/lib/knowledge/format";
import {
  knowledgeDocumentPreviewQueryOptions,
  knowledgeDocumentQueryOptions,
} from "@/lib/knowledge/queries";
import type { KnowledgeBase, KnowledgeDocument } from "@/lib/knowledge/types";
import { shortWhen } from "@/lib/short-when";
import { cn } from "@/lib/utils";

/** The coloured tag the Figma puts before each name (PDF red, sheets green, Word blue). */
export function kindTag(mimeType: string): { label: string; tone: string } {
  const label = knowledgeDocumentKind(mimeType);
  const short =
    label === "Word"
      ? "DOCX"
      : label === "Excel"
        ? "XLSX"
        : label === "Markdown"
          ? "MD"
          : label === "Texto"
            ? "TXT"
            : label.slice(0, 4);
  const tone =
    short === "PDF"
      ? "bg-[#fdecea] text-[#b42318] dark:bg-[#3a1d1b] dark:text-[#f3a59c]"
      : short === "XLSX" || short === "CSV"
        ? "bg-[#e7f6ec] text-[#1e7a46] dark:bg-[#17301f] dark:text-[#8fd6a8]"
        : short === "DOCX"
          ? "bg-[#e8f0fe] text-[#1a56c4] dark:bg-[#18263f] dark:text-[#9dbcf5]"
          : "bg-(--bg-muted) text-(--text-muted)";
  return { label: short, tone };
}

export function KindTag({
  className,
  mimeType,
}: {
  className?: string;
  mimeType: string;
}) {
  const tag = kindTag(mimeType);
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded px-1.5 py-0.5 font-semibold text-[10px] leading-3 tracking-[0.4px]",
        tag.tone,
        className,
      )}
    >
      {tag.label}
    </span>
  );
}

/** Where the document's bytes are served, for a viewer that needs the file itself. */
export function knowledgeDocumentContentUrl(
  baseId: string,
  documentId: string,
) {
  return `/api/knowledge/bases/${encodeURIComponent(baseId)}/documents/${encodeURIComponent(documentId)}/content`;
}

/** The open document's title in the column header: its tag, then its name (Figma 163:377445). */
export function KnowledgeDocumentTitle({
  document,
}: {
  document: KnowledgeDocument;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <KindTag mimeType={document.mimeType} />
      <span
        className="min-w-0 truncate font-medium text-(--text-strong) text-[14px]"
        title={document.title}
      >
        {document.title}
      </span>
    </span>
  );
}

/** The "…" of the open document: Drive's original, prepare again, delete. */
export function KnowledgeDocumentMenu({
  canManage,
  document,
  onDelete,
  onReprocess,
}: {
  canManage: boolean;
  document: KnowledgeDocument;
  onDelete: () => void;
  onReprocess: () => void;
}) {
  const { t } = useTranslation();
  if (!canManage && !document.sourceUrl) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={t("More options for {{name}}", {
              name: document.title,
            })}
            size="icon-sm"
            type="button"
            variant="ghost"
          />
        }
      >
        <IconDots aria-hidden="true" className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {document.sourceUrl ? (
          <DropdownMenuItem
            render={
              <a
                href={document.sourceUrl}
                rel="noreferrer noopener"
                target="_blank"
              />
            }
          >
            <GoogleDriveMark />
            {t("Open in Google Drive")}
          </DropdownMenuItem>
        ) : null}
        {canManage ? (
          <>
            <DropdownMenuItem onClick={onReprocess}>
              <IconRefresh />
              {t("Prepare again")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onDelete} variant="destructive">
              <IconTrash />
              {t("Delete document")}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * One document of a collection, open in the column beside the table (Figma 163:377445): where it
 * came from and when, Download, the large preview, its details and how it is ready for the agents.
 *
 * IT IS THE SAME PREVIEW THE CONVERSATION USES (`delivered-file-panel.tsx`), through the shared
 * body: a sheet, a PDF, a Markdown document or an Office render, chosen by the server from the
 * bytes. The table is for finding the document; this is for reading it without downloading.
 */
export function KnowledgeDocumentColumn({
  base,
  canManage,
  document,
  onReprocess,
}: {
  base: KnowledgeBase;
  canManage: boolean;
  document: KnowledgeDocument;
  onReprocess: () => void;
}) {
  const { t, i18n } = useTranslation();
  const preview = useQuery(
    knowledgeDocumentPreviewQueryOptions(base.id, document.id),
  );
  const detail = useQuery(knowledgeDocumentQueryOptions(document.id));
  const chunks = detail.data?.chunks ?? null;
  const drive = document.sourceType === "google_drive";
  const kind = knowledgeDocumentKind(document.mimeType);
  const tag = kindTag(document.mimeType).label;
  const added = new Date(document.createdAt);
  const addedLabel = Number.isFinite(added.getTime())
    ? new Intl.DateTimeFormat(i18n.language, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      }).format(added)
    : "";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-3 px-4 py-3">
        <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-[13px] text-foreground">
          {drive ? <GoogleDriveMark /> : null}
          {drive ? "Google Drive" : t("Uploaded", { context: "document" })} ·{" "}
          {shortWhen(document.createdAt)}
        </span>
        <Button
          render={(props) => (
            <a
              {...props}
              download={document.title}
              href={knowledgeDocumentContentUrl(base.id, document.id)}
            />
          )}
          size="sm"
          variant="outline"
        >
          <IconDownload aria-hidden="true" />
          {t("Download")}
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-[22px] overflow-y-auto px-5 pt-5 pb-6 max-sm:px-4">
        <div
          className="h-[500px] shrink-0 overflow-auto rounded-[10px] bg-(--bg-hover) p-4 max-sm:h-[60svh]"
          data-testid="knowledge-preview-body"
        >
          {preview.isPending ? (
            <p className="text-muted-foreground text-sm">{t("Opening…")}</p>
          ) : preview.data ? (
            <FilePreviewBody
              bytesUrl={knowledgeDocumentContentUrl(base.id, document.id)}
              data={preview.data}
            />
          ) : (
            <p className="text-muted-foreground text-sm">
              {t(
                "This document couldn't be opened here. Download it to see it.",
              )}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-0.5">
          <PanelProp label={t("Type")}>
            {`${tag} · ${t(kind === "PDF" || kind === "Word" || kind === "Markdown" || kind === "Texto" ? "document" : kind === "Excel" || kind === "CSV" ? "spreadsheet" : "file").toLocaleLowerCase(i18n.language)}`}
          </PanelProp>
          <PanelProp label={t("Size")}>
            {formatKnowledgeBytes(document.sizeBytes, i18n.language)}
          </PanelProp>
          <PanelProp label={t("Origin")}>
            {drive ? "Google Drive" : t("Sent from the computer")}
          </PanelProp>
          <PanelProp label={t("Pages")}>{document.pageCount ?? "—"}</PanelProp>
          <PanelProp label={t("Added")}>{addedLabel}</PanelProp>
        </div>
        <div className="flex flex-col gap-0.5">
          <p className="font-semibold text-[12px] text-muted-foreground leading-[15px]">
            {t("Ready for the agents")}
          </p>
          <div className="flex h-8 min-w-0 items-center gap-2">
            <IconMessageCircle
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">
              {chunks === null
                ? t("Prepared for the search")
                : t("Split into {{count}} passages for the search", {
                    count: chunks,
                  })}
            </span>
            <span className="shrink-0 text-[12px] text-muted-foreground">
              {base.embedding?.status === "ready"
                ? t("search by meaning")
                : t("search by words")}
            </span>
          </div>
          {canManage ? (
            <Button
              className="h-6 w-fit px-2.5 text-(--text-brand) text-[12.5px]"
              onClick={onReprocess}
              size="sm"
              type="button"
              variant="ghost"
            >
              <IconRefresh aria-hidden="true" />
              {t("Prepare again")}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
