import type { DeliveredFilePart } from "@openbot/shared/delivered-file";
import { IconDownload } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import {
  deliveredFileUrl,
  fileKindIcon,
  fileKindLabel,
  fileKindTone,
  formatFileSize,
} from "@/lib/files/delivered";
import { cn } from "@/lib/utils";

/**
 * A file a Bot delivered, drawn in the transcript as a card.
 *
 * ONE CARD, NOT A THUMBNAIL. What a Bot delivers is usually something to read, and a screenshot-shaped
 * tile says nothing about how many sheets a workbook has or what a PDF holds. The card states the
 * four facts somebody needs to decide whether to open it — type, name, size, and one press to
 * download — and pressing the name opens the panel, which is the point of the feature: reading it
 * without leaving the conversation.
 *
 * IT ALIGNS START, WITH THE BOT. A person's own files align end (see `TranscriptAttachments`), and
 * the two must not be confused: what the person attached is theirs to check, what the Bot delivered
 * is the Bot's answer.
 */
export function DeliveredFileCard({
  file,
  channelId,
  onOpen,
}: {
  file: DeliveredFilePart;
  channelId: string;
  /** Opens the panel on this file. Without it the card is only a download. */
  onOpen?: (file: DeliveredFilePart) => void;
}) {
  const { t, i18n } = useTranslation();
  const kind = t(fileKindLabel(file.kind, file.name));
  return (
    <div
      className="flex w-full max-w-md items-center gap-3 rounded-xl border border-border bg-card p-2.5"
      data-testid={`delivered-file-${file.fileId}`}
    >
      <span
        className={cn(
          "grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-background",
          fileKindTone(file.kind, file.name),
        )}
      >
        <Icon icon={fileKindIcon(file.kind, file.name)} size={20} />
      </span>
      <button
        className="min-w-0 flex-1 rounded-md text-left outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={() => onOpen?.(file)}
        type="button"
      >
        <span className="block truncate font-medium text-sm" title={file.name}>
          {file.name}
        </span>
        <span className="block text-muted-foreground text-xs">
          {kind} · {formatFileSize(file.size, i18n.language)}
        </span>
      </button>
      <Button
        aria-label={t("Download {{name}}", { name: file.name })}
        render={(props) => (
          <a
            {...props}
            download={file.name}
            href={deliveredFileUrl(channelId, file.fileId)}
          />
        )}
        size="icon-sm"
        variant="ghost"
      >
        <IconDownload />
      </Button>
    </div>
  );
}
