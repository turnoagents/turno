import type {
  DeliveredFilePart,
  FilePreview,
  FilePreviewSheet,
} from "@openbot/shared/delivered-file";
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronLeft,
  IconCopy,
  IconDots,
  IconDownload,
  IconExternalLink,
  IconEye,
  IconFolderOpen,
  IconLoader2,
  IconRefresh,
  IconShare,
  IconTerminal2,
  IconX,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import {
  type ComponentProps,
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { OfficeFileIcon } from "@/components/office/office-file-icon";

const LazyOfficeEditorShell = lazy(() =>
  import("@/components/office/office-editor-shell").then((m) => ({
    default: m.OfficeEditorShell,
  })),
);
import { useTranslation } from "react-i18next";
import { Streamdown } from "streamdown";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DESKTOP_DOWNLOAD,
  desktopSystem,
  isDesktopDownload,
  revealDownload,
  showLabel,
} from "@/lib/desktop/downloads";
import { desktopShell } from "@/lib/desktop/shell";
import {
  dataRowCount,
  deliveredFileUrl,
  deliveredPreviewUrl,
  fileKindIcon,
  fileKindLabel,
  fileKindTone,
  formatFileSize,
  isOfficeFile,
  readPreview,
} from "@/lib/files/delivered";
import { markdownComponents, markdownPlugins } from "@/lib/markdown";
import { useOpenOfficeFile } from "@/lib/office/queries";
import { cn } from "@/lib/utils";

/**
 * The panel for one file a Bot delivered, and the way back to the conversation's Files tab (#693).
 *
 * KEYED BY THE FILE ID, NOT BY WHAT THE CARD KNEW. The card already holds a name, a size and a kind,
 * but the panel is reached by `?file=` too — after a reload, from a link — and only the server can
 * answer for a file id on its own. So the preview is the source of truth for everything drawn here,
 * and the card's facts are only a placeholder while it arrives.
 *
 * THE FILE IS NEVER RENDERED ON THIS ORIGIN. Every viewer below goes through one of three
 * boundaries, all of them the server's design:
 *
 *   - the PDF and the media go through a Blob URL, because the download route answers
 *     `application/octet-stream` with `nosniff` on purpose, so a frame pointed at it would download
 *     instead of render;
 *   - HTML and Word go into `<iframe sandbox="">`, where scripts do not run and the frame has an
 *     opaque origin;
 *   - an image is an `<img>` with a Blob URL, so an SVG is decoded as a picture and its script, if
 *     one survived, never executes.
 *
 * A `none` file — a zip, a binary — is a card with a name, a size and a download. A viewer that
 * would show mojibake is worse than saying plainly that there is nothing to show.
 */
export function DeliveredFilePanel({
  channelId,
  fileId,
  known,
  openFiles = [],
  onOpenFile,
  onCloseFile,
  onBack,
  onLoaded,
}: {
  channelId: string;
  fileId: string;
  /** What the transcript's card already knew, drawn until the preview answers. */
  known?: DeliveredFilePart;
  /** The files open in this panel, drawn as the chips above the file. */
  openFiles?: readonly DeliveredFilePart[];
  onOpenFile?: (file: DeliveredFilePart) => void;
  onCloseFile?: (fileId: string) => void;
  /** Back to the Files list, leaving the open files as they are. */
  onBack?: () => void;
  /** Tells the caller about the file once the preview names it, so a cold open gets a chip. */
  onLoaded?: (file: DeliveredFilePart) => void;
}) {
  const preview = usePreview(channelId, fileId);
  const loadedRef = useRef(onLoaded);
  loadedRef.current = onLoaded;
  useEffect(() => {
    if (!preview.data) return;
    loadedRef.current?.({
      type: "file",
      fileId: preview.data.id,
      name: preview.data.name,
      size: preview.data.size,
      mimeType: preview.data.mimeType,
      kind: preview.data.kind,
    });
  }, [preview.data]);

  if (preview.isPending)
    return (
      <FilePanelSkeleton
        channelId={channelId}
        fileId={fileId}
        known={known}
        onBack={onBack}
        onCloseFile={onCloseFile}
        openFiles={openFiles}
        onOpenFile={onOpenFile}
      />
    );
  if (!preview.data)
    return (
      <div className="flex min-h-full flex-col">
        <div className="sticky top-0 z-30 bg-card">
          <FileHeader
            channelId={channelId}
            fileId={fileId}
            known={known}
            onBack={onBack}
            onCloseFile={onCloseFile}
          />
        </div>
        <div className="px-5 py-8 sm:px-7">
          <NothingToShow
            channelId={channelId}
            file={known}
            fileId={fileId}
            message={
              known
                ? "Couldn't open this file."
                : "That file is no longer available."
            }
            onRetry={() => void preview.refetch()}
          />
        </div>
      </div>
    );
  return (
    <FilePanelBody
      channelId={channelId}
      fileId={fileId}
      data={preview.data}
      known={known}
      onBack={onBack}
      onCloseFile={onCloseFile}
      openFiles={openFiles}
      onOpenFile={onOpenFile}
    />
  );
}

function FilePanelBody({
  channelId,
  fileId,
  data,
  known,
  onBack,
  onCloseFile,
  openFiles,
  onOpenFile,
}: {
  channelId: string;
  fileId: string;
  data: FilePreview;
  known?: DeliveredFilePart;
  onBack?: () => void;
  onCloseFile?: (fileId: string) => void;
  openFiles: readonly DeliveredFilePart[];
  onOpenFile?: (file: DeliveredFilePart) => void;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<"preview" | "code">("preview");
  const [editingOffice, setEditingOffice] = useState(false);
  const [officeDocId, setOfficeDocId] = useState<string | null>(null);
  const openOffice = useOpenOfficeFile({
    onOpened: (document) => setOfficeDocId(document.id),
  });
  // A different file is a different reading, always opening on the rendered view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: fileId resets the view on purpose.
  useEffect(() => {
    setView("preview");
    setEditingOffice(false);
    setOfficeDocId(null);
  }, [fileId]);
  const canSwitch = data.kind === "markdown";
  const officeCapable = isOfficeFile(data.name, data.kind);

  if (officeCapable && editingOffice) {
    if (!officeDocId) {
      return (
        <div
          className="flex min-h-full flex-col"
          data-slot="delivered-file-office-editor"
        >
          {openOffice.isError ? (
            <div className="m-4 rounded-xl border border-border bg-card p-4 text-sm">
              <p className="font-medium text-foreground">
                {t("Couldn't open this file in Turno")}
              </p>
              <p className="mt-1 text-muted-foreground text-xs">
                {openOffice.error instanceof Error
                  ? openOffice.error.message
                  : t("Try again")}
              </p>
              <Button
                className="mt-3 h-8 text-xs"
                onClick={() => {
                  openOffice.reset();
                  setEditingOffice(false);
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("Close")}
              </Button>
            </div>
          ) : (
            <ViewerSkeleton />
          )}
        </div>
      );
    }
    return (
      <div
        className="flex min-h-full flex-col"
        data-slot="delivered-file-office-editor"
      >
        <Suspense fallback={<ViewerSkeleton />}>
          <LazyOfficeEditorShell
            docId={officeDocId}
            onClose={() => {
              setEditingOffice(false);
              setOfficeDocId(null);
            }}
            onExpandFullScreen={(id) => {
              window.location.assign(`/files/${encodeURIComponent(id)}`);
            }}
          />
        </Suspense>
      </div>
    );
  }
  return (
    <div className="flex min-h-full flex-col" data-slot="delivered-file-panel">
      <div className="sticky top-0 z-30 bg-card">
        <FileChips
          activeId={fileId}
          files={openFiles}
          onClose={onCloseFile}
          onOpen={onOpenFile}
        />
        <FileHeader
          channelId={channelId}
          data={data}
          fileId={fileId}
          known={known}
          onBack={onBack}
          onCloseFile={onCloseFile}
          onView={canSwitch ? setView : undefined}
          view={view}
        />
      </div>
      <div
        className="min-w-0 px-5 pt-2.5 pb-5 sm:px-7 sm:pt-[22px] sm:pb-6"
        data-slot="delivered-file-content"
      >
        <div
          className={cn(
            "min-w-0 text-[14px] text-text-default leading-[22px]",
            "[&_h1]:mt-0 [&_h1]:mb-3 [&_h1]:text-[21px] [&_h1]:font-semibold [&_h1]:leading-[28px] [&_h1]:text-text-strong",
            "[&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-[16px] [&_h2]:font-semibold [&_h2]:leading-[24px] [&_h2]:text-text-strong",
            "[&_h3]:mt-4 [&_h3]:mb-2 [&_h3]:text-[14px] [&_h3]:font-semibold [&_h3]:text-text-strong",
            "[&_p]:mb-3 [&_p]:text-[14px] [&_p]:leading-[22px]",
            "[&_ul]:mb-3 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:mb-3 [&_ol]:list-decimal [&_ol]:pl-5",
            "[&_li]:my-0.5 [&_li]:text-[14px] [&_li]:leading-[22px]",
            "[&_a]:break-words [&_a]:underline [&_a]:underline-offset-2 [&_a]:[overflow-wrap:anywhere]",
            "[&_pre]:max-w-full [&_pre]:overflow-x-auto",
            "[&_code[class*=language-]]:block [&_code[class*=language-]]:max-w-full [&_code[class*=language-]]:overflow-x-auto [&_code[class*=language-]]:whitespace-pre [&_code[class*=language-]]:rounded-xl [&_code[class*=language-]]:border [&_code[class*=language-]]:border-border-default [&_code[class*=language-]]:bg-bg-sunken [&_code[class*=language-]]:p-4 [&_code[class*=language-]]:font-mono [&_code[class*=language-]]:text-[12.5px] [&_code[class*=language-]]:leading-5",
            "[&_strong]:font-semibold [&_strong]:text-text-strong",
          )}
        >
          {officeCapable ? (
            <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3 py-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <OfficeFileIcon kind={data.kind} name={data.name} size={32} />
                <span className="truncate text-xs text-muted-foreground">
                  {data.name}
                </span>
              </div>
              <Button
                className="h-7 shrink-0 rounded-lg bg-foreground px-3 text-background text-xs hover:bg-foreground/90"
                onClick={() => {
                  setEditingOffice(true);
                  if (officeDocId) return;
                  void fetch(deliveredFileUrl(channelId, fileId))
                    .then((response) => {
                      if (!response.ok) {
                        throw new Error(
                          `Não foi possível baixar o arquivo (${response.status}).`,
                        );
                      }
                      return response.arrayBuffer();
                    })
                    .then((bytes) =>
                      openOffice.mutate({
                        fileId,
                        fileName: data.name,
                        bytes,
                      }),
                    )
                    .catch(() => undefined);
                }}
                size="sm"
                type="button"
              >
                {data.kind === "presentation" ? "Abrir" : "Editar no Turno"}
              </Button>
            </div>
          ) : null}
          <FilePreviewBody
            bytesUrl={deliveredFileUrl(channelId, data.id)}
            data={data}
            view={view}
          />
        </div>
      </div>
    </div>
  );
}

/** The filename and kind, for callers that only need the title strip (tests and older panels). */
export function DeliveredFileTitle({
  channelId,
  fileId,
  known,
}: {
  channelId: string;
  fileId: string;
  known?: DeliveredFilePart;
}) {
  const { t } = useTranslation();
  const preview = usePreview(channelId, fileId);
  const name = preview.data?.name ?? known?.name;
  const kind = preview.data?.kind ?? known?.kind;
  const size = preview.data?.size;
  if (!name || !kind)
    return (
      <span className="truncate text-sm" data-slot="delivered-file-title">
        {t("File")}
      </span>
    );
  return (
    <span
      className="flex min-w-0 flex-1 items-center gap-2"
      data-slot="delivered-file-title"
    >
      <span className={cn("shrink-0", fileKindTone(kind, name))}>
        <Icon icon={fileKindIcon(kind, name)} size={16} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm" title={name}>
          {name}
        </span>
        <span className="block truncate text-muted-foreground text-xs">
          {fileKindLabel(kind, name)}
          {size !== undefined ? (
            <>
              {" · "}
              <Size bytes={size} />
            </>
          ) : null}
        </span>
      </span>
    </span>
  );
}

function usePreview(channelId: string, fileId: string) {
  return useQuery({
    queryKey: ["delivered-file", channelId, fileId],
    queryFn: async (): Promise<FilePreview | null> => {
      const response = await fetch(deliveredPreviewUrl(channelId, fileId), {
        credentials: "include",
      });
      if (!response.ok) return null;
      return readPreview(await response.json().catch(() => null));
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

/**
 * The file's bytes as a Blob URL, made once and revoked when its viewer goes away.
 *
 * A BLOB RATHER THAN THE ROUTE for the viewers that need a document or a picture: the route is
 * `application/octet-stream` with `nosniff`, deliberately, because it serves whatever a Bot
 * produced. The Blob carries the type the server sniffed off the bytes and is revoked on unmount, so
 * a 50 MB file does not stay in memory for the life of the tab.
 */
function useBytesObjectUrl(bytesUrl: string): string | null {
  const { data } = useQuery({
    queryKey: ["file-bytes", bytesUrl],
    queryFn: async (): Promise<Blob | null> => {
      const response = await fetch(bytesUrl, { credentials: "include" });
      if (!response.ok) return null;
      return response.blob();
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const url = useMemo(() => (data ? URL.createObjectURL(data) : null), [data]);
  useEffect(() => {
    if (!url) return;
    return () => URL.revokeObjectURL(url);
  }, [url]);
  return url;
}

/**
 * The body of a file preview: the sheet, the PDF frame, the picture, the Markdown.
 *
 * `bytesUrl` is where the file's own bytes are served — the conversation's delivered-file route or a
 * knowledge document's content route. Taking the URL rather than a channel id is what lets a second
 * screen (the knowledge base) show the same viewer without a copy of it.
 */
export function FilePreviewBody({
  bytesUrl,
  data,
  view = "preview",
}: {
  bytesUrl: string;
  data: FilePreview;
  /** The Markdown file's two readings: the rendered document, or its source. */
  view?: "preview" | "code";
}) {
  const { t } = useTranslation();
  if ((data.kind === "markdown" || data.kind === "code") && !data.text?.trim())
    return (
      <p className="text-muted-foreground text-sm">
        {t("This document has no readable content.")}
      </p>
    );
  switch (data.kind) {
    case "pdf":
      return <PdfView bytesUrl={bytesUrl} data={data} />;
    case "image":
      return <ImageView bytesUrl={bytesUrl} data={data} />;
    case "spreadsheet":
      return <SheetView data={data} />;
    case "document":
      return <DocumentView data={data} />;
    case "markdown":
      /*
       * THE DOCUMENT'S OWN MARKDOWN, WITH STREAMDOWN'S DEFAULTS. Nothing here passes the reply's
       * remark plugins: those turn a single line ending into a break and `[n]` into a citation
       * button, which is right for a chat message and wrong for a file somebody wrote. Leaving the
       * prop alone keeps GFM, and with it the tables a report is likely to have.
       */
      return view === "code" ? (
        <MarkdownSource data={data} />
      ) : (
        <Streamdown
          components={fileMarkdownComponents}
          plugins={markdownPlugins}
        >
          {data.text ?? ""}
        </Streamdown>
      );
    case "code":
      return <CodeView data={data} />;
    case "html":
      return <HtmlView data={data} />;
    case "audio":
    case "video":
      return <MediaView bytesUrl={bytesUrl} kind={data.kind} />;
    default:
      return (
        <p className="text-muted-foreground text-sm">
          {t(
            "There's no preview for this kind of file. Download it to open it.",
          )}
        </p>
      );
  }
}

/** The type badge: the extension in capitals, "MD" for Markdown, "FILE" when nothing names it. */
function fileBadge(name: string | undefined, kind: string | undefined): string {
  if (name) {
    const dot = name.lastIndexOf(".");
    const extension = dot > 0 ? name.slice(dot + 1).toUpperCase() : "";
    if (extension.length >= 2 && extension.length <= 4) return extension;
  }
  if (kind === "markdown") return "MD";
  if (kind === "html") return "HTML";
  if (kind === "none") return "FILE";
  return (kind ?? "file").slice(0, 3).toUpperCase();
}

function FileKindBadge({
  name,
  kind,
  size = "md",
  className,
}: {
  name?: string;
  kind?: string;
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 place-items-center font-bold text-text-brand",
        size === "sm"
          ? "size-8 rounded-full bg-bg-canvas text-[9px]"
          : "size-[34px] rounded-[10px] bg-bg-selected text-[10px]",
        className,
      )}
      data-slot="delivered-file-kind"
    >
      {fileBadge(name, kind)}
    </span>
  );
}

/** The chips of the files this panel has open; clicking one switches without leaving the tab. */
function FileChips({
  files,
  activeId,
  onOpen,
  onClose,
}: {
  files: readonly DeliveredFilePart[];
  activeId: string;
  onOpen?: (file: DeliveredFilePart) => void;
  onClose?: (fileId: string) => void;
}) {
  const { t } = useTranslation();
  const [overflow, setOverflow] = useState(false);
  if (files.length === 0) return null;
  /*
   * THE ACTIVE CHIP IS ALWAYS ONE OF THE TWO ON SCREEN. A row that scrolled the open file out of
   * sight would hide which file the panel is showing; the rest of a long list lives behind "+N".
   */
  const active = files.find((file) => file.fileId === activeId);
  const ordered = active
    ? [active, ...files.filter((file) => file.fileId !== activeId)]
    : files;
  const shown = ordered.slice(0, 2);
  const hidden = files.filter(
    (file) => !shown.some((entry) => entry.fileId === file.fileId),
  );
  return (
    <div
      className="relative hidden shrink-0 items-center gap-1.5 px-3 pt-0.5 pb-2.5 sm:flex"
      data-slot="delivered-file-chips"
    >
      {shown.map((file) => {
        const selected = file.fileId === activeId;
        return (
          <div
            className={cn(
              "flex h-7 max-w-[180px] shrink-0 items-center gap-1.5 rounded-full pr-2 pl-1.5",
              selected ? "bg-bg-hover" : "border border-border-default",
            )}
            key={file.fileId}
          >
            <span
              className={cn(
                "grid size-[18px] shrink-0 place-items-center rounded-full",
                selected ? "bg-bg-canvas" : "bg-bg-muted",
              )}
            >
              <span className="font-bold text-[7px] text-text-brand">
                {fileBadge(file.name, file.kind)}
              </span>
            </span>
            <button
              aria-label={file.name}
              className={cn(
                "flex min-w-0 flex-1 items-baseline text-[12.5px] font-medium outline-none focus-visible:underline",
                selected ? "text-text-strong" : "text-text-muted",
              )}
              onClick={() => onOpen?.(file)}
              title={file.name}
              type="button"
            >
              <ChipName name={file.name} />
            </button>
            <button
              aria-label={t("Close {{name}}", { name: file.name })}
              className="grid size-3.5 shrink-0 place-items-center rounded-sm text-text-muted outline-none hover:text-text-strong focus-visible:ring-2 focus-visible:ring-border-focus"
              onClick={() => onClose?.(file.fileId)}
              type="button"
            >
              <IconX aria-hidden="true" className="size-3" stroke={2} />
            </button>
          </div>
        );
      })}
      {hidden.length > 0 ? (
        <div className="relative z-50 shrink-0">
          {overflow ? (
            <button
              aria-label={t("Close menu")}
              className="fixed inset-0 z-40 bg-transparent"
              onClick={() => setOverflow(false)}
              type="button"
            />
          ) : null}
          <button
            aria-expanded={overflow}
            aria-haspopup="menu"
            aria-label={t("More files")}
            className="flex h-7 shrink-0 items-center rounded-full border border-border-default px-2 font-medium text-text-muted text-xs outline-none hover:bg-bg-hover hover:text-text-strong focus-visible:ring-2 focus-visible:ring-border-focus"
            onClick={() => setOverflow((next) => !next)}
            type="button"
          >
            +{hidden.length > 99 ? "99+" : hidden.length}
          </button>
          {overflow ? (
            <div
              aria-label={t("More files")}
              className="absolute top-full right-0 z-50 mt-1.5 max-h-64 w-64 overflow-y-auto rounded-xl border border-border-default bg-bg-surface p-1 shadow-[0_12px_16px_rgba(26,26,38,0.14)]"
              role="menu"
            >
              {hidden.map((file) => (
                <button
                  className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-text-default outline-none hover:bg-bg-hover focus-visible:bg-bg-hover"
                  key={file.fileId}
                  onClick={() => {
                    onOpen?.(file);
                    setOverflow(false);
                  }}
                  role="menuitem"
                  title={file.name}
                  type="button"
                >
                  <span className="min-w-0 flex-1 truncate">{file.name}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The name with its extension kept: the base truncates, the ".md" never does. */
function ChipName({ name }: { name: string }) {
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 && name.length - dot <= 7 ? name.slice(dot) : "";
  const base = extension ? name.slice(0, dot) : name;
  return (
    <span className="flex min-w-0 items-baseline">
      <span className="truncate">{base}</span>
      <span className="shrink-0">{extension}</span>
    </span>
  );
}

/** The file's own header: back, type, name, preview/code, and what can be done with it. */
function FileHeader({
  channelId,
  fileId,
  data,
  known,
  view,
  onView,
  onBack,
  onCloseFile,
  skeleton = false,
}: {
  channelId: string;
  fileId: string;
  data?: FilePreview;
  known?: DeliveredFilePart;
  view?: "preview" | "code";
  onView?: (view: "preview" | "code") => void;
  onBack?: () => void;
  onCloseFile?: (fileId: string) => void;
  skeleton?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const name = data?.name ?? known?.name;
  const kind = data?.kind ?? known?.kind;
  const size = data?.size ?? known?.size;
  const kindLabel = name && kind ? t(fileKindLabel(kind, name)) : undefined;
  const details =
    kindLabel !== undefined
      ? `${kindLabel}${size !== undefined ? ` · ${formatFileSize(size, i18n.language)}` : ""}`
      : undefined;
  const bytesUrl = deliveredFileUrl(channelId, fileId);
  return (
    <div
      className="relative shrink-0 bg-card"
      data-slot="delivered-file-header"
    >
      {/*
       * The Files bar is the top of the file view on a phone, so the scrim passes under it and
       * covers only what the menu is about. On a wide window the header stays above it too.
       */}
      <div className="hidden items-center gap-2.5 border-y border-border-default px-3 py-2.5 sm:flex">
        <BackButton onBack={onBack} />
        <FileKindBadge kind={kind} name={name} />
        <div className="min-w-0 flex-1">
          <p
            className="truncate font-semibold text-sm text-text-strong"
            title={name}
          >
            {name ?? t("File")}
          </p>
          {skeleton ? (
            <Skeleton className="mt-1.5 h-3 w-28 bg-bg-muted dark:bg-bg-hover" />
          ) : (
            <p className="truncate text-text-muted text-xs">{details}</p>
          )}
        </div>
        <div
          className={cn(
            "flex shrink-0 items-center gap-1.5",
            skeleton && "pointer-events-none opacity-50",
          )}
        >
          {skeleton ? (
            <ViewSegment onChange={() => undefined} value="preview" />
          ) : onView && view ? (
            <ViewSegment onChange={onView} value={view} />
          ) : null}
          {data ? (
            <FileActions
              bytesUrl={bytesUrl}
              canCopy={Boolean(data.text)}
              fileId={fileId}
              name={data.name}
              onCloseFile={onCloseFile}
              text={data.text}
            />
          ) : skeleton ? (
            <FileActions
              bytesUrl={bytesUrl}
              canCopy
              fileId={fileId}
              name={name ?? t("File")}
              onCloseFile={onCloseFile}
              text=""
            />
          ) : null}
        </div>
      </div>
      <div className="relative z-50 flex items-center gap-2 px-4 pt-1 pb-2 sm:hidden">
        <BackButton className="size-11" onBack={onBack} />
        <div className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-full bg-bg-muted px-3">
          <FileKindBadge kind={kind} name={name} size="sm" />
          <div className="min-w-0 flex-1">
            <p
              className="truncate font-semibold text-sm text-text-strong"
              title={name}
            >
              {name ?? t("File")}
            </p>
            {skeleton ? (
              <Skeleton className="mt-1 h-2.5 w-32 bg-bg-muted dark:bg-bg-hover" />
            ) : (
              <p className="truncate text-[11.5px] text-text-muted">
                {t("Files")}
                {details ? ` · ${details}` : ""}
              </p>
            )}
          </div>
        </div>
        <div
          className={cn(
            "shrink-0",
            skeleton && "pointer-events-none opacity-50",
          )}
        >
          {data ? (
            <FileActions
              bytesUrl={bytesUrl}
              canCopy={Boolean(data.text)}
              compact
              fileId={fileId}
              name={data.name}
              onCloseFile={onCloseFile}
              text={data.text}
            />
          ) : (
            <MoreMenuButton
              fileId={fileId}
              name={name ?? t("File")}
              onCloseFile={onCloseFile}
              size="lg"
            />
          )}
        </div>
      </div>
      {skeleton ? (
        <div className="mx-4 mb-2 opacity-50 pointer-events-none sm:hidden">
          <ViewSegment fullWidth onChange={() => undefined} value="preview" />
        </div>
      ) : onView && view ? (
        <div className="mx-4 mb-2 sm:hidden">
          <ViewSegment fullWidth onChange={onView} value={view} />
        </div>
      ) : null}
    </div>
  );
}

function BackButton({
  onBack,
  className,
}: {
  onBack?: () => void;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <Button
      aria-label={t("Back to files")}
      className={cn(
        "size-[30px] shrink-0 rounded-full bg-bg-muted text-text-default hover:bg-bg-hover hover:text-text-strong",
        className,
      )}
      disabled={!onBack}
      onClick={onBack}
      size="icon"
      title={t("Back to files")}
      type="button"
      variant="ghost"
    >
      <IconChevronLeft aria-hidden="true" className="size-4" />
    </Button>
  );
}

function ViewSegment({
  value,
  onChange,
  fullWidth,
}: {
  value: "preview" | "code";
  onChange: (next: "preview" | "code") => void;
  fullWidth?: boolean;
}) {
  const { t } = useTranslation();
  const item = (
    next: "preview" | "code",
    icon: React.ReactNode,
    label: string,
  ) => {
    const active = value === next;
    return (
      <button
        aria-selected={active}
        className={cn(
          "flex items-center justify-center gap-1.5 rounded-full px-2.5 font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-border-focus",
          fullWidth ? "h-7 flex-1 text-[14px]" : "h-[26px] text-[12.5px]",
          active
            ? "bg-bg-canvas text-text-strong shadow-sm dark:bg-bg-hover"
            : "text-text-muted hover:text-text-strong",
        )}
        onClick={() => onChange(next)}
        role="tab"
        type="button"
      >
        {icon}
        {label}
      </button>
    );
  };
  return (
    <div
      aria-label={t("File view")}
      className={cn(
        "flex items-center gap-0.5 rounded-full bg-bg-muted p-[3px]",
        fullWidth ? "h-[34px] w-full" : "h-8",
      )}
      role="tablist"
    >
      {item(
        "preview",
        <IconEye aria-hidden className="size-3.5" />,
        t("Preview"),
      )}
      {item(
        "code",
        <IconTerminal2 aria-hidden className="size-3.5" />,
        t("Code"),
      )}
    </div>
  );
}

/** The actions at the right of the header, and the menu behind the last of them. */
function FileActions({
  bytesUrl,
  fileId,
  name,
  text,
  canCopy,
  onCloseFile,
  compact = false,
}: {
  bytesUrl: string;
  fileId: string;
  name: string;
  text?: string;
  canCopy: boolean;
  onCloseFile?: (fileId: string) => void;
  /** The phone bar has only the "…"; the menu carries the other actions. */
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const finder = desktopShell() !== null;
  const finderLabel = showLabel(desktopSystem());
  const copy = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.add({ title: t("Couldn't copy"), type: "error" });
    }
  };
  const download = () => {
    const anchor = document.createElement("a");
    anchor.href = bytesUrl;
    anchor.download = name;
    anchor.rel = "noopener";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  };
  const reveal = async () => {
    if (!finder || revealing) return;
    setRevealing(true);
    let finish: (() => void) | undefined;
    const told = new Promise<Parameters<typeof revealDownload>[0] | null>(
      (resolve) => {
        const timer = window.setTimeout(() => {
          finish?.();
          resolve(null);
        }, 8_000);
        const heard = (event: Event) => {
          const detail = (event as CustomEvent<unknown>).detail;
          if (!isDesktopDownload(detail) || detail.fileName !== name) return;
          finish?.();
          resolve(detail);
        };
        finish = () => {
          window.clearTimeout(timer);
          window.removeEventListener(DESKTOP_DOWNLOAD, heard);
        };
        window.addEventListener(DESKTOP_DOWNLOAD, heard);
      },
    ).finally(() => setRevealing(false));
    download();
    const downloadTold = await told;
    if (!downloadTold?.saved) return;
    await revealDownload(downloadTold);
  };
  if (compact)
    return (
      <MoreMenuButton
        bytesUrl={bytesUrl}
        canCopy={canCopy}
        fileId={fileId}
        name={name}
        onCloseFile={onCloseFile}
        size="lg"
        text={text}
      />
    );
  return (
    <div className="flex items-center gap-1" data-slot="delivered-file-actions">
      {canCopy ? (
        <Button
          aria-label={t("Copy text")}
          className={ACTION_BUTTON}
          onClick={() => void copy()}
          size="icon"
          title={copied ? t("Copied") : t("Copy text")}
          type="button"
          variant="ghost"
        >
          {copied ? (
            <IconCheck aria-hidden="true" className="size-4" />
          ) : (
            <IconCopy aria-hidden="true" className="size-4" />
          )}
        </Button>
      ) : null}
      <Button
        aria-label={t("Download")}
        className={ACTION_BUTTON}
        render={(props) => <a {...props} download={name} href={bytesUrl} />}
        size="icon"
        title={t("Download")}
        variant="ghost"
      >
        <IconDownload aria-hidden="true" className="size-4" />
      </Button>
      {finder ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                aria-label={finderLabel}
                className={cn(ACTION_BUTTON, "hover:bg-bg-hover")}
                disabled={revealing}
                onClick={() => void reveal()}
                size="icon"
                type="button"
                variant="ghost"
              >
                <IconFolderOpen aria-hidden="true" className="size-4" />
              </Button>
            }
          />
          <TooltipContent>{finderLabel}</TooltipContent>
        </Tooltip>
      ) : null}
      <MoreMenuButton
        bytesUrl={bytesUrl}
        canCopy={canCopy}
        fileId={fileId}
        name={name}
        onCloseFile={onCloseFile}
        text={text}
      />
    </div>
  );
}

function MoreMenuButton({
  bytesUrl,
  fileId,
  name,
  text,
  canCopy = false,
  onCloseFile,
  size = "md",
}: {
  bytesUrl?: string;
  fileId: string;
  name: string;
  text?: string;
  canCopy?: boolean;
  onCloseFile?: (fileId: string) => void;
  size?: "md" | "lg";
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    menu.current?.focus();
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [open]);
  const close = () => setOpen(false);
  const copy = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast.add({ title: t("Copied"), type: "success" });
    } catch {
      toast.add({ title: t("Couldn't copy"), type: "error" });
    }
    close();
  };
  const download = () => {
    if (!bytesUrl) return;
    const anchor = document.createElement("a");
    anchor.href = bytesUrl;
    anchor.download = name;
    anchor.rel = "noopener";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    close();
  };
  const share = async () => {
    if (!bytesUrl) return;
    try {
      const blob = await (await fetch(bytesUrl)).blob();
      const file = new File([blob], name, { type: blob.type });
      if (navigator.canShare?.({ files: [file] }))
        await navigator.share({ files: [file], title: name });
      else await navigator.share({ title: name, url: bytesUrl });
    } catch {
      // The person closed the share sheet, or the system refused; nothing to add.
    }
    close();
  };
  const canShare = typeof navigator !== "undefined" && "share" in navigator;
  return (
    <div className="relative z-50" data-slot="delivered-file-more">
      {open ? (
        <button
          aria-label={t("Close menu")}
          className="fixed inset-x-0 top-14 bottom-0 z-40 bg-overlay-scrim sm:inset-0 sm:bg-transparent"
          onClick={close}
          type="button"
        />
      ) : null}
      <Button
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={t("More actions")}
        className={cn(ACTION_BUTTON, size === "lg" && "size-11 rounded-full")}
        onClick={() => setOpen((next) => !next)}
        size="icon"
        title={t("More actions")}
        type="button"
        variant="ghost"
      >
        <IconDots aria-hidden="true" className="size-4" />
      </Button>
      {open ? (
        <div
          aria-label={t("File actions")}
          className="absolute top-full right-0 z-50 mt-2 w-[252px] rounded-[26px] border border-border-default bg-bg-surface p-1.5 shadow-[0_12px_16px_rgba(26,26,38,0.14)]"
          ref={menu}
          role="menu"
          tabIndex={-1}
        >
          {canCopy ? (
            <MenuItem
              icon={<IconCopy aria-hidden className="size-5" />}
              label={t("Copy text")}
              onClick={() => void copy()}
            />
          ) : null}
          {bytesUrl ? (
            <MenuItem
              icon={<IconDownload aria-hidden className="size-5" />}
              label={t("Download")}
              onClick={download}
            />
          ) : null}
          {canShare ? (
            <MenuItem
              icon={<IconShare aria-hidden className="size-5" />}
              label={t("Share")}
              onClick={() => void share()}
            />
          ) : null}
          {canShare ? (
            <MenuItem
              icon={<IconExternalLink aria-hidden className="size-5" />}
              label={t("Open in another app")}
              onClick={() => void share()}
            />
          ) : null}
          <div className="my-1 h-px bg-border-default" />
          <MenuItem
            icon={<IconX aria-hidden className="size-5" />}
            label={t("Close file")}
            onClick={() => {
              onCloseFile?.(fileId);
              close();
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

function MenuItem({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      className="flex h-12 w-full items-center gap-3 rounded-[20px] px-3.5 text-left text-[16px] text-text-default outline-none hover:bg-bg-hover focus-visible:bg-bg-hover"
      onClick={onClick}
      role="menuitem"
      type="button"
    >
      {icon}
      {label}
    </button>
  );
}

const ACTION_BUTTON =
  "size-[30px] shrink-0 rounded-full text-text-muted hover:bg-bg-hover hover:text-text-strong";

/** A file the panel cannot draw: why, and the download that always works. */
function NothingToShow({
  channelId,
  file,
  fileId,
  message,
  onRetry,
}: {
  channelId: string;
  file: DeliveredFilePart | undefined;
  fileId: string;
  message: string;
  /** Failure only: ask the server once more without leaving the header. */
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid place-items-center gap-3 py-8 text-center">
      <p className="max-w-sm text-muted-foreground text-sm">{t(message)}</p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {onRetry ? (
          <Button onClick={onRetry} size="sm" variant="outline">
            <IconRefresh />
            {t("Try again")}
          </Button>
        ) : null}
        <DownloadButton
          channelId={channelId}
          fileId={fileId}
          name={file?.name ?? "file"}
        />
      </div>
    </div>
  );
}

function DownloadButton({
  channelId,
  fileId,
  name,
}: {
  channelId: string;
  fileId: string;
  name: string;
}) {
  const { t } = useTranslation();
  return (
    <Button
      className="ml-auto shrink-0"
      render={(props) => (
        <a
          {...props}
          download={name}
          href={deliveredFileUrl(channelId, fileId)}
        />
      )}
      size="sm"
      variant="secondary"
    >
      <IconDownload />
      {t("Download")}
    </Button>
  );
}

function PdfView({ bytesUrl, data }: { bytesUrl: string; data: FilePreview }) {
  const { t } = useTranslation();
  const url = useBytesObjectUrl(bytesUrl);
  if (!url) return <ViewerSkeleton />;
  return (
    <iframe
      className="h-[calc(100vh-11rem)] w-full rounded-lg border border-border"
      src={url}
      title={t("Preview of {{name}}", { name: data.name })}
    />
  );
}

function ImageView({
  bytesUrl,
  data,
}: {
  bytesUrl: string;
  data: FilePreview;
}) {
  const url = useBytesObjectUrl(bytesUrl);
  if (!url) return <ViewerSkeleton />;
  return (
    <div className="grid place-items-center rounded-lg bg-muted/30 p-3">
      <img
        alt={data.name}
        className="max-h-[calc(100vh-12rem)] max-w-full rounded-lg object-contain"
        src={url}
      />
    </div>
  );
}

function SheetView({ data }: { data: FilePreview }) {
  const { t, i18n } = useTranslation();
  const sheets = data.sheets ?? [];
  const [active, setActive] = useState(0);
  const sheet = sheets[active] ?? sheets[0];
  if (!sheet) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("This spreadsheet has no rows to show.")}
      </p>
    );
  }
  return (
    <div className="flex min-w-0 flex-col">
      {sheets.length > 1 ? (
        <Tabs
          className="mb-2"
          onValueChange={(value) => setActive(Number(value))}
          value={String(active)}
        >
          <TabsList>
            {sheets.map((entry, index) => (
              <TabsTrigger key={entry.name} value={String(index)}>
                {entry.name}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      ) : null}
      <SheetTable locale={i18n.language} sheet={sheet} />
    </div>
  );
}

function SheetTable({
  sheet,
  locale,
}: {
  sheet: FilePreviewSheet;
  locale: string;
}) {
  const { t } = useTranslation();
  const columns = sheet.rows.reduce(
    (widest, row) => Math.max(widest, row.length),
    0,
  );
  const [header, ...body] = sheet.rows;
  const number = new Intl.NumberFormat(locale);
  return (
    <>
      {/*
       * A GRID WITH NO SORTING, unlike the gallery's table: this is a file being read, and a heading
       * that looked pressable but changed nothing would be a control that lies. Whoever needs to sort
       * has the download.
       */}
      <div
        className="max-h-[calc(100vh-15rem)] overflow-auto rounded-lg border border-border"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Overflow regions need keyboard focus to scroll in Safari.
        tabIndex={0}
      >
        <table className="w-full border-collapse text-left text-sm">
          <caption className="sr-only">
            {t("Preview of {{name}}", { name: sheet.name })}
          </caption>
          {header ? (
            <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
              <tr>
                {Array.from({ length: columns }, (_, index) => (
                  <th
                    className="border-b border-border px-2.5 py-1.5 font-medium"
                    // biome-ignore lint/suspicious/noArrayIndexKey: a cell's identity is its column.
                    key={index}
                    scope="col"
                  >
                    {header[index] ?? ""}
                  </th>
                ))}
              </tr>
            </thead>
          ) : null}
          <tbody>
            {body.map((row, rowIndex) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a sheet row's identity is its line.
              <tr key={`row-${rowIndex}`}>
                {Array.from({ length: columns }, (_, columnIndex) => (
                  <td
                    className="max-w-[18rem] truncate border-b border-border/60 px-2.5 py-1.5"
                    // biome-ignore lint/suspicious/noArrayIndexKey: a cell's identity is its column.
                    key={columnIndex}
                    title={row[columnIndex] ?? ""}
                  >
                    {row[columnIndex] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-muted-foreground text-xs">
        {body.length < dataRowCount(sheet.totalRows)
          ? t("Showing {{shown}} of {{total}} rows", {
              shown: number.format(body.length),
              total: number.format(dataRowCount(sheet.totalRows)),
            })
          : t("{{count}} rows", {
              count: dataRowCount(sheet.totalRows),
            })}
      </p>
    </>
  );
}

function DocumentView({ data }: { data: FilePreview }) {
  const { t } = useTranslation();
  if (!data.html) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("This document has no readable content.")}
      </p>
    );
  }
  return (
    <iframe
      className="h-[calc(100vh-11rem)] w-full rounded-lg border border-border bg-white"
      sandbox=""
      srcDoc={data.html}
      title={t("Preview of {{name}}", { name: data.name })}
    />
  );
}

/**
 * Code and plain text: one block, highlighted, numbered, bounded by the server.
 *
 * The text is wrapped in a fenced block and handed to the same Streamdown the reply uses, so the
 * highlighting is the app's one highlighter rather than a second copy here.
 */
function CodeView({ data }: { data: FilePreview }) {
  const language = data.language ?? "text";
  return (
    <>
      <div
        className="max-h-[calc(100vh-12rem)] overflow-auto rounded-lg border border-border"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Overflow regions need keyboard focus to scroll in Safari.
        tabIndex={0}
      >
        <Streamdown
          className="text-[13px]"
          components={markdownComponents}
          lineNumbers
          plugins={markdownPlugins}
        >
          {`\`\`\`${language}\n${data.text ?? ""}\n\`\`\``}
        </Streamdown>
      </div>
      {data.truncated ? <TruncatedNote /> : null}
    </>
  );
}

/** A Markdown file's source, for the "Código" side of the file's own segment. */
function MarkdownSource({ data }: { data: FilePreview }) {
  return (
    <>
      <pre className="overflow-auto whitespace-pre-wrap break-words rounded-xl border border-border-default bg-bg-sunken p-4 font-mono text-[12.5px] leading-5">
        <code>{data.text ?? ""}</code>
      </pre>
      {data.truncated ? <TruncatedNote /> : null}
    </>
  );
}

function TruncatedNote() {
  const { t } = useTranslation();
  return (
    <p className="mt-2 flex items-center gap-1.5 text-muted-foreground text-xs">
      <IconAlertTriangle aria-hidden="true" className="size-3.5" />
      {t(
        "This preview is the first part of the file. Download it to see everything.",
      )}
    </p>
  );
}

/**
 * An HTML file, in a frame with `sandbox=""`: no scripts, no same-origin, no forms, no popups.
 *
 * THE SANDBOX IS THE BOUNDARY, not the server's sanitizer — the preview route does not sanitize a
 * delivered `.html` at all, and says so in its own comment. What protects this origin is that the
 * frame has an opaque one; a script inside it would fail to run even if it survived.
 */
function HtmlView({ data }: { data: FilePreview }) {
  const { t } = useTranslation();
  const [showSource, setShowSource] = useState(false);
  return (
    <div className="flex min-w-0 flex-col">
      <div className="mb-2 flex justify-end">
        <Button
          aria-pressed={showSource}
          onClick={() => setShowSource((shown) => !shown)}
          size="sm"
          variant="ghost"
        >
          {showSource ? t("See the page") : t("See the code")}
        </Button>
      </div>
      {showSource ? (
        <pre className="max-h-[calc(100vh-13rem)] overflow-auto rounded-lg border border-border bg-muted/30 p-3 text-[12.5px]">
          <code>{data.text ?? ""}</code>
        </pre>
      ) : (
        <iframe
          className="h-[calc(100vh-13rem)] w-full rounded-lg border border-border bg-white"
          sandbox=""
          srcDoc={data.text ?? ""}
          title={t("Preview of {{name}}", { name: data.name })}
        />
      )}
    </div>
  );
}

function MediaView({
  bytesUrl,
  kind,
}: {
  bytesUrl: string;
  kind: "audio" | "video";
}) {
  const url = useBytesObjectUrl(bytesUrl);
  if (!url) return <ViewerSkeleton />;
  return (
    <div className="grid place-items-center p-3">
      {/*
       * NO CAPTION TRACK IS OFFERED, and there is no way to draw one: a delivered audio or video
       * file arrives with the bytes a Bot produced, and a `.vtt` beside it is not part of the
       * contract. The lint rule asks for captions on any media element; the honest answer here is
       * that the file is what it is, and the person can download it to watch with their own player.
       */}
      {kind === "audio" ? (
        // biome-ignore lint/a11y/useMediaCaption: a delivered file carries no caption track.
        <audio className="w-full" controls src={url} />
      ) : (
        // biome-ignore lint/a11y/useMediaCaption: a delivered file carries no caption track.
        <video
          className="max-h-[calc(100vh-12rem)] w-full rounded-lg"
          controls
          src={url}
        />
      )}
    </div>
  );
}

/** The size, told from a file id alone by the preview it already fetched. */
function Size({ bytes }: { bytes: number }) {
  const { i18n } = useTranslation();
  return <>{formatFileSize(bytes, i18n.language)}</>;
}

/**
 * A wide table in a narrow panel keeps its columns and scrolls sideways, with the edge fading and
 * one line saying how to see the rest until the first horizontal move.
 */
function MarkdownTable({ children, ...props }: ComponentProps<"table">) {
  const { t } = useTranslation();
  const area = useRef<HTMLDivElement>(null);
  const [moved, setMoved] = useState(false);
  const [wider, setWider] = useState(false);
  useEffect(() => {
    const element = area.current;
    if (!element) return;
    const measure = () =>
      setWider(element.scrollWidth > element.clientWidth + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="relative my-3 sm:my-4">
      <div
        className="overflow-x-auto rounded-xl border border-border-default"
        onScroll={() => setMoved(true)}
        ref={area}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Overflow regions need keyboard focus to scroll in Safari.
        tabIndex={0}
      >
        <table
          {...props}
          className={cn(
            "w-full border-collapse text-left text-[13px] tabular-nums",
            "[&_thead]:bg-bg-sunken [&_th]:border-border-default [&_th]:border-b [&_th]:px-3.5 [&_th]:py-2.5 [&_th]:font-medium [&_th]:text-text-muted",
            "[&_td]:border-border-default [&_td]:border-t [&_td]:px-3.5 [&_td]:py-3 [&_td]:align-top [&_td]:text-text-strong",
            "min-w-[560px] sm:min-w-0",
          )}
        >
          {children}
        </table>
      </div>
      {wider && !moved ? (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-11 rounded-r-xl bg-gradient-to-l from-card to-transparent sm:hidden"
          />
          <div className="mt-2 flex items-center gap-2 text-text-muted text-xs sm:hidden">
            <span className="text-[11.5px]">
              {t("Slide to see the whole table")}
            </span>
            <span className="ml-auto block h-1 w-14 rounded-full bg-bg-muted">
              <span className="block h-1 w-9 rounded-full bg-text-faint" />
            </span>
          </div>
        </>
      ) : null}
    </div>
  );
}

/** Inline code is a quiet chip; a fenced block is left to Streamdown's own highlighter. */
function MarkdownCode({
  className,
  children,
  ...props
}: ComponentProps<"code">) {
  if (className?.includes("language-") || className?.includes("shiki"))
    return (
      <code className={className} {...props}>
        {children}
      </code>
    );
  return (
    <code
      className="break-words rounded-md bg-bg-muted px-1.5 py-0.5 font-mono text-[0.9em] text-text-strong [overflow-wrap:anywhere]"
      {...props}
    >
      {children}
    </code>
  );
}

const fileMarkdownComponents = {
  ...markdownComponents,
  table: MarkdownTable,
  code: MarkdownCode,
};

/** The file while the server answers: the real name, bars for everything still arriving. */
function FilePanelSkeleton({
  channelId,
  fileId,
  known,
  openFiles,
  onBack,
  onCloseFile,
  onOpenFile,
}: {
  channelId: string;
  fileId: string;
  known?: DeliveredFilePart;
  openFiles: readonly DeliveredFilePart[];
  onBack?: () => void;
  onCloseFile?: (fileId: string) => void;
  onOpenFile?: (file: DeliveredFilePart) => void;
}) {
  const { t } = useTranslation();
  const name = known?.name ?? t("File");
  return (
    <div
      className="flex min-h-full flex-col"
      data-slot="delivered-file-skeleton"
    >
      <div className="sticky top-0 z-30 bg-card">
        <FileChips
          activeId={fileId}
          files={openFiles}
          onClose={onCloseFile}
          onOpen={onOpenFile}
        />
        <FileHeader
          channelId={channelId}
          fileId={fileId}
          known={known}
          onBack={onBack}
          onCloseFile={onCloseFile}
          skeleton
        />
      </div>
      <div className="flex min-w-0 flex-col gap-3 px-5 pt-2.5 pb-5 sm:px-7 sm:pt-[22px] sm:pb-6">
        <Skeleton className="h-[22px] w-3/4 bg-bg-muted dark:bg-bg-hover" />
        <Skeleton className="h-4 w-full bg-bg-muted dark:bg-bg-hover" />
        <Skeleton className="h-4 w-11/12 bg-bg-muted dark:bg-bg-hover" />
        <Skeleton className="h-4 w-4/5 bg-bg-muted dark:bg-bg-hover" />
        <div className="mt-3 overflow-hidden rounded-xl border border-border-default">
          <Skeleton className="h-9 w-full rounded-none bg-bg-sunken dark:bg-bg-hover" />
          <div className="flex flex-col gap-2 border-border-default border-t p-3.5">
            <Skeleton className="h-3.5 w-full bg-bg-muted dark:bg-bg-hover" />
            <Skeleton className="h-3.5 w-10/12 bg-bg-muted dark:bg-bg-hover" />
            <Skeleton className="h-3.5 w-11/12 bg-bg-muted dark:bg-bg-hover" />
          </div>
        </div>
        <p className="mt-4 flex items-center gap-2 text-text-muted text-xs">
          <IconLoader2
            aria-hidden="true"
            className="size-4 motion-safe:animate-spin"
          />
          {t("Opening {{name}}…", { name })}
        </p>
      </div>
    </div>
  );
}

function ViewerSkeleton() {
  return <Skeleton className="h-[60vh] w-full rounded-xl" />;
}
