import { IconDownload } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import {
  type ConversationFile,
  conversationFilesQueryOptions,
} from "@/lib/channels/conversation-files";
import { useNoBotComputers } from "@/lib/deployment/queries";
import {
  deliveredFileUrl,
  fileKindIcon,
  fileKindLabel,
  fileKindTone,
  formatFileSize,
} from "@/lib/files/delivered";
import { icons } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { ComputerFiles } from "./computer-files";

/**
 * The files of THIS conversation: what its people attached and what its Bot delivered.
 *
 * WHY NOT THE WORKSPACE. This tab used to list the agent computer's `/workspace`, which on a team
 * deployment is the shared folder: every clone, every duplicated name, and nothing on screen saying
 * which of them the person had actually sent or received here. A file the Bot delivered into the
 * conversation is already an attachment row on the channel (`files/deliver.ts`), so the panel can
 * answer the question people were asking — "what is in this conversation?" — from the conversation
 * itself, with the same membership check the download route uses.
 *
 * THE WORKSPACE IS NOT GONE. Deployments that run agent computers keep it one press away, behind the
 * link at the bottom, for the times somebody really does want to look at the folder. It is a
 * secondary view on purpose: the tab opens on what was sent, not on a disk.
 */
export function ConversationFiles({
  channelId,
  agentId,
  onOpen,
}: {
  channelId: string;
  /** The Bot whose workspace the secondary link opens; absent closes that door. */
  agentId?: string;
  /** Opens the file panel. Without it the name and the download still work. */
  onOpen?: (file: ConversationFile) => void;
}) {
  const { t, i18n } = useTranslation();
  const [workspace, setWorkspace] = useState(false);
  const noComputers = useNoBotComputers();
  const listing = useQuery(conversationFilesQueryOptions(channelId));

  if (workspace && agentId) {
    return (
      <div
        className="flex min-h-0 flex-col gap-3"
        data-testid="conversation-files"
      >
        <button
          className="flex items-center gap-1 self-start text-muted-foreground text-xs hover:text-foreground"
          onClick={() => setWorkspace(false)}
          type="button"
        >
          <Icon icon={icons.action.back} size={14} />
          {t("Back to this conversation's files")}
        </button>
        <ComputerFiles agentId={agentId} />
      </div>
    );
  }

  const files = listing.data?.files ?? [];

  return (
    <div
      className="flex min-h-0 flex-col gap-3"
      data-testid="conversation-files"
    >
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <Icon icon={icons.computer.files} size={14} />
        <span className="truncate">{t("Files in this conversation")}</span>
        <Button
          aria-label={t("Refresh files")}
          className="-my-1 ml-auto h-6 px-2 text-xs"
          onClick={() => void listing.refetch()}
          size="sm"
          type="button"
          variant="ghost"
        >
          <Icon icon={icons.action.retry} size={14} />
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">
        {t("What you attached and what the agent delivered here.")}
      </p>

      {listing.isPending ? (
        <p className="text-muted-foreground text-sm" role="status">
          {t("Loading files…")}
        </p>
      ) : listing.error ? (
        <p className="text-destructive text-sm" role="alert">
          {listing.error.message}
        </p>
      ) : files.length === 0 ? (
        <div className="rounded-lg border border-dashed p-4 text-center">
          <p className="font-medium text-sm">
            {t("No files in this conversation yet.")}
          </p>
          <p className="mt-1 text-muted-foreground text-xs">
            {t("Attach a file, or ask the agent to deliver one.")}
          </p>
        </div>
      ) : (
        <ul
          className="flex flex-col gap-1"
          data-testid="conversation-file-list"
        >
          {files.map((file) => (
            <li key={file.id}>
              <FileRow
                file={file}
                channelId={channelId}
                locale={i18n.language}
                onOpen={onOpen}
              />
            </li>
          ))}
        </ul>
      )}

      {listing.data?.truncated ? (
        <p className="text-muted-foreground text-xs">
          {t("Only the most recent files are shown.")}
        </p>
      ) : null}

      {agentId && noComputers === false ? (
        <button
          className="mt-1 self-start text-muted-foreground text-xs underline-offset-2 hover:text-foreground hover:underline"
          onClick={() => setWorkspace(true)}
          type="button"
        >
          {t("See the agent's workspace")}
        </button>
      ) : null}
    </div>
  );
}

/** One file, with the four facts somebody needs to decide whether to open it. */
function FileRow({
  file,
  channelId,
  locale,
  onOpen,
}: {
  file: ConversationFile;
  channelId: string;
  locale: string;
  onOpen?: (file: ConversationFile) => void;
}) {
  const { t } = useTranslation();
  const kind = t(fileKindLabel(file.kind, file.name));
  const when = sentLabel(file.sentAt, locale);
  const meta = [kind, formatFileSize(file.size, locale), when].filter(Boolean);
  const who =
    file.sender.name ||
    (file.sender.kind === "agent" ? t("Agent") : t("Someone"));
  return (
    <div
      className="flex min-w-0 items-center gap-2.5 rounded-lg px-1.5 py-1.5 hover:bg-muted/50"
      data-testid={`conversation-file-${file.id}`}
    >
      <span
        className={cn(
          "grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-background",
          fileKindTone(file.kind, file.name),
        )}
      >
        <Icon icon={fileKindIcon(file.kind, file.name)} size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <button
          className="block w-full truncate rounded-md text-left font-medium text-sm outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onClick={() => onOpen?.(file)}
          title={file.name}
          type="button"
        >
          {file.name}
        </button>
        <p className="truncate text-muted-foreground text-xs">
          {meta.join(" · ")}
        </p>
        <p className="truncate text-muted-foreground text-xs">
          {file.sender.kind === "agent"
            ? t("Delivered by {{name}}", { name: who })
            : t("Sent by {{name}}", { name: who })}
        </p>
      </div>
      <Button
        aria-label={t("Download {{name}}", { name: file.name })}
        render={(props) => (
          <a
            {...props}
            download={file.name}
            href={deliveredFileUrl(channelId, file.id)}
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

/**
 * When the file was sent, short: today's files say the time, older ones say the day.
 *
 * THE LANGUAGE'S OWN FORMAT, from `Intl`, so pt-BR reads "16/11" and English "Nov 16" without this
 * file knowing which one is on.
 */
function sentLabel(sentAt: string, locale: string): string {
  const date = new Date(sentAt);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return new Intl.DateTimeFormat(
    locale,
    sameDay
      ? { hour: "2-digit", minute: "2-digit" }
      : { day: "2-digit", month: "short" },
  ).format(date);
}
