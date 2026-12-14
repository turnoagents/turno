import {
  IconChevronLeft,
  IconDots,
  IconDownload,
  IconFolder,
  IconInfoCircle,
  IconMessageCircle,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { FilePreviewBody } from "@/components/files/delivered-file-panel";
import { DetailPanel, PanelProp } from "@/components/layout/detail-panel";
import {
  badgeOf,
  badgeTone,
  FileTypeTag,
  LibraryFileMenuItems,
  MoveMenuButton,
  receivedLabel,
} from "@/components/library/library-file-actions";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import i18n from "@/i18n";
import { formatFileSize } from "@/lib/files/delivered";
import { libraryKindLabel } from "@/lib/library/labels";
import {
  type LibraryFile,
  type LibraryFolder,
  libraryFileQueryOptions,
  libraryPreviewQueryOptions,
} from "@/lib/library/queries";
import { cn } from "@/lib/utils";

type Destination = { id: string; name: string } | null;

/** "PDF · document": the tag, then what kind of thing it is (Figma 160:370922). */
function typeLabel(file: LibraryFile, t: (key: string) => string): string {
  const kind = t(
    file.kind === "pdf" ? "Document" : libraryKindLabel(file.kind),
  ).toLocaleLowerCase(i18n.language);
  return `${badgeOf(file)} · ${kind}`;
}

function FileMenu({
  file,
  folders,
  onMove,
  onNewFolder,
}: {
  file: LibraryFile;
  folders: readonly LibraryFolder[];
  onMove: (folder: Destination) => void;
  onNewFolder: () => void;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={t("File actions: {{name}}", { name: file.name })}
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
          onMove={onMove}
          onNewFolder={onNewFolder}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * One file of the Library, open in the column beside the grid (Figma 160:370922, dragged wider in
 * 160:372269): its tag and name, who sent it and when with Move and Download, the large preview,
 * the details, and the conversations it shows up in. On a phone it is the whole screen with its
 * own top bar and Move / Download at the foot (157:345831). The body is the same viewer the
 * conversation uses (`FilePreviewBody`); the file is never read by this screen.
 */
export function LibraryPreviewPanel({
  agentPicture,
  agentSeed,
  children,
  file,
  folders,
  onClose,
  onMove,
  onNewFolder,
}: {
  agentPicture?: string | null;
  agentSeed?: string;
  children: ReactNode;
  file: LibraryFile | null;
  folders: readonly LibraryFolder[];
  onClose: () => void;
  onMove: (file: LibraryFile, folder: Destination) => void;
  onNewFolder: (file: LibraryFile) => void;
}) {
  const { t } = useTranslation();
  const [width, setWidth] = useState(440);
  const [info, setInfo] = useState(false);
  const detail = useQuery({
    ...libraryFileQueryOptions(file?.id ?? ""),
    enabled: file !== null,
  });
  const preview = useQuery({
    ...libraryPreviewQueryOptions(file?.previewUrl ?? ""),
    enabled: file !== null,
  });
  const current =
    file && detail.data?.file?.id === file.id ? detail.data.file : file;
  const sources = detail.data?.sources ?? [];
  const sourceId = current?.conversation?.id ?? current?.conversations[0]?.id;

  const move = (folder: Destination) => {
    if (current) onMove(current, folder);
  };
  const newFolder = () => {
    if (current) onNewFolder(current);
  };
  const face = (size: number) =>
    current?.sender.agentId ? (
      <AgentFace
        imageUrl={agentPicture ?? undefined}
        name={current.sender.name}
        seed={agentSeed ?? current.sender.agentId}
        size={size}
      />
    ) : null;
  const tag = current ? (
    <FileTypeTag badge={badgeOf(current)} tone={badgeTone(badgeOf(current))} />
  ) : null;

  const title = current ? (
    <span className="flex min-w-0 items-center gap-2">
      {tag}
      <span
        className="min-w-0 truncate font-medium text-(--text-strong) text-[14px]"
        title={current.name}
      >
        {current.name}
      </span>
    </span>
  ) : (
    t("File")
  );

  const content = current ? (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* The phone's own top bar (Figma 157:345831): back, tag and name, details, menu. */}
      <div className="flex h-[52px] shrink-0 items-center gap-2 border-border border-b px-2 sm:hidden">
        <Button
          aria-label={t("Back")}
          onClick={onClose}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <IconChevronLeft aria-hidden="true" />
        </Button>
        <div className="min-w-0 flex-1">{title}</div>
        <Button
          aria-label={t("Details")}
          aria-pressed={info}
          onClick={() => setInfo((open) => !open)}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <IconInfoCircle aria-hidden="true" />
        </Button>
        <FileMenu
          file={current}
          folders={folders}
          onMove={move}
          onNewFolder={newFolder}
        />
      </div>
      {/* Who sent it and when, with the two things one does to a file. */}
      <div className="flex shrink-0 items-center gap-3 px-4 py-3 max-sm:hidden">
        <span className="flex min-w-0 flex-1 items-center gap-2.5 text-[13px] text-foreground leading-4">
          {face(16)}
          <span className="truncate">
            {current.sender.name} · {receivedLabel(current.lastSeenAt)}
          </span>
        </span>
        <MoveMenuButton
          file={current}
          folders={folders}
          onMove={move}
          onNewFolder={newFolder}
          trigger={
            <Button size="sm" type="button" variant="outline">
              <IconFolder aria-hidden="true" />
              {t("Move")}
            </Button>
          }
        />
        <Button
          render={(props) => (
            <a {...props} download={current.name} href={current.downloadUrl} />
          )}
          size="sm"
          variant="outline"
        >
          <IconDownload aria-hidden="true" />
          {t("Download")}
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-[22px] overflow-y-auto px-5 pt-5 pb-6 max-sm:p-0">
        <div
          className="h-[500px] shrink-0 overflow-auto rounded-[10px] bg-(--bg-muted) p-4 max-sm:h-auto max-sm:min-h-0 max-sm:flex-1 max-sm:rounded-none"
          data-testid="library-preview-body"
        >
          {preview.isPending ? (
            <p className="text-muted-foreground text-sm">{t("Opening…")}</p>
          ) : preview.data ? (
            <FilePreviewBody
              bytesUrl={current.downloadUrl}
              data={preview.data}
            />
          ) : (
            <p className="text-muted-foreground text-sm">
              {t("This file couldn't be opened here. Download it to see it.")}
            </p>
          )}
        </div>
        <div
          className={cn(
            "flex flex-col gap-[22px] max-sm:px-5 max-sm:pb-5",
            !info && "max-sm:hidden",
          )}
        >
          <div className="flex flex-col gap-0.5">
            <PanelProp label={t("Type")}>{typeLabel(current, t)}</PanelProp>
            <PanelProp label={t("Size")}>
              {formatFileSize(current.size, i18n.language)}
            </PanelProp>
            <PanelProp label={t("From")}>
              <span className="flex min-w-0 items-center gap-3">
                {face(18)}
                <span className="truncate">{current.sender.name}</span>
              </span>
            </PanelProp>
            <PanelProp label={t("Folder")}>
              {current.folder?.name ?? t("Out of folders")}
            </PanelProp>
            <PanelProp label={t("Received")}>
              {receivedLabel(current.firstSeenAt)}
            </PanelProp>
          </div>
          {sources.length > 0 || sourceId ? (
            <div className="flex flex-col gap-0.5">
              {sources.length > 0 ? (
                <p className="font-semibold text-[12px] text-muted-foreground leading-[15px]">
                  {t("Shows up in {{count}} conversations", {
                    count: sources.length,
                  })}
                </p>
              ) : null}
              {sources.map((source, index) => (
                <Link
                  className="flex h-8 min-w-0 items-center gap-2 rounded-md text-[13px] text-foreground outline-none hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-ring"
                  key={source.attachmentId}
                  params={{ channelId: source.channelId }}
                  to="/channel/$channelId"
                >
                  <IconMessageCircle
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {source.channelTitle}
                  </span>
                  <span className="shrink-0 text-[12px] text-muted-foreground">
                    {source.sender.name} ·{" "}
                    {index === 0 ? t("source") : receivedLabel(source.sentAt)}
                  </span>
                </Link>
              ))}
              {sourceId ? (
                <Button
                  className="h-6 w-fit px-2.5 text-[12.5px] text-(--status-info)"
                  render={(props) => (
                    <Link
                      {...props}
                      params={{ channelId: sourceId }}
                      to="/channel/$channelId"
                    />
                  )}
                  size="sm"
                  variant="ghost"
                >
                  <IconMessageCircle aria-hidden="true" />
                  {t("Open source conversation")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  ) : null;

  // The phone's foot (Figma 157:345831): Move to folder beside a dark Download.
  const footer = current ? (
    <div className="flex shrink-0 gap-2 border-border border-t px-4 py-3 sm:hidden">
      <MoveMenuButton
        file={current}
        folders={folders}
        onMove={move}
        onNewFolder={newFolder}
        trigger={
          <Button className="flex-1" type="button" variant="outline">
            {t("Move to folder")}
          </Button>
        }
      />
      <Button
        className="flex-1"
        render={(props) => (
          <a {...props} download={current.name} href={current.downloadUrl} />
        )}
      >
        <IconDownload aria-hidden="true" />
        {t("Download")}
      </Button>
    </div>
  ) : null;

  return (
    <DetailPanel
      actions={
        current ? (
          <FileMenu
            file={current}
            folders={folders}
            onMove={move}
            onNewFolder={newFolder}
          />
        ) : null
      }
      detail={content}
      detailScroll={false}
      detailWidth={width}
      footer={footer}
      hideHeaderOnMobile
      maxDetailWidth={720}
      minDetailWidth={320}
      onClose={onClose}
      onDetailWidthChange={setWidth}
      open={file !== null}
      resizeLabel={t("Resize the file column")}
      splitCards
      title={title}
    >
      {children}
    </DetailPanel>
  );
}
