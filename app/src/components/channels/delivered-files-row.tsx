import type { DeliveredFilePart } from "@openbot/shared/delivered-file";
import { memo } from "react";
import { DeliveredFileCard } from "@/components/files/delivered-file-card";

/**
 * The files a Bot delivered on one turn, as a stack of cards where its message begins.
 *
 * ONE COLUMN, NOT A ROW. A person's attachments are pictures and read well side by side; a delivered
 * file is a document with a name, and three names in a row either truncate to nothing or force the
 * transcript wider. A short stack keeps every name readable.
 *
 * COMPARED BY VALUE, because `toVisibleChatItems` runs on every render and hands this a fresh array
 * of fresh objects each time; the default `React.memo` on those identities would miss every chunk of
 * a streaming answer. Same reason and same shape as `sameAttachmentRow`.
 */
export function sameDeliveredRow(
  previous: { files: readonly DeliveredFilePart[] },
  next: { files: readonly DeliveredFilePart[] },
): boolean {
  if (previous.files.length !== next.files.length) return false;
  return previous.files.every((file, index) => {
    const other = next.files[index];
    return (
      other !== undefined &&
      file.fileId === other.fileId &&
      file.name === other.name &&
      file.size === other.size &&
      file.kind === other.kind
    );
  });
}

export const DeliveredFilesRow = memo(function DeliveredFilesRow({
  channelId,
  files,
  onOpen,
}: {
  channelId: string;
  files: readonly DeliveredFilePart[];
  onOpen?: (file: DeliveredFilePart) => void;
}) {
  return (
    <div className="flex flex-col items-start gap-2">
      {files.map((file) => (
        <DeliveredFileCard
          channelId={channelId}
          file={file}
          key={file.fileId}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}, sameDeliveredRow);
