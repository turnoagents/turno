import { IconExternalLink, IconPlus } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import type { CardStatus } from "@/lib/board/cards";
import { CARD_STATUSES, STATUS_NAME } from "@/lib/board/cards";
import type { BoardDeliveryItem, BoardItemEvent } from "@/lib/board/stage2";
import {
  type FilePreviewKind,
  fileKindIcon,
  fileKindLabel,
  formatFileSize,
} from "@/lib/files/delivered";
import { BotMarkdown } from "@/lib/markdown";
import { AssigneeAvatar } from "./assignee-avatar";
import { StatusIcon } from "./board-icons";

/** The line's time: "10:38" today, "ontem 14:02", then "6 dez 14:02" (Figma 143:46465). */
export function eventTime(
  iso: string,
  locale: string,
  now: Date = new Date(),
): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return "";
  const clock = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
  const midnight = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);
  if (days === 0) return clock;
  if (days === 1)
    return `${new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-1, "day")} ${clock}`;
  const parts = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
  }).formatToParts(at);
  const part = (type: string) =>
    (parts.find((item) => item.type === type)?.value ?? "").replace(/\.$/, "");
  return locale.startsWith("pt")
    ? `${part("day")} ${part("month")} ${clock}`
    : `${part("month")} ${part("day")} ${clock}`;
}

const statusOf = (value: string | null): CardStatus | null =>
  CARD_STATUSES.find((status) => status === value) ?? null;

const faceOf = (actor: BoardItemEvent["actor"]) => ({
  kind: actor.kind === "agent" ? ("agent" as const) : ("person" as const),
  id: actor.id ?? "",
  name: actor.name,
  imageUrl: actor.imageUrl ?? null,
});

/** A file the agent delivered: what it is, and one press to open it in the conversation. */
export function CardFile({
  file,
  onOpen,
}: {
  file: Pick<BoardDeliveryItem, "name" | "kind" | "sizeBytes">;
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation();
  const kind = file.kind as FilePreviewKind;
  return (
    <button
      aria-label={t("Open {{title}}", { title: file.name })}
      className="flex h-10 w-full min-w-0 items-center gap-2 rounded-[8px] border border-(--border-default) bg-(--bg-canvas) px-[11px] text-left outline-none transition-colors hover:bg-(--bg-hover) focus-visible:ring-3 focus-visible:ring-ring/50 max-sm:h-11"
      onClick={onOpen}
      type="button"
    >
      <Icon
        className="shrink-0 text-(--text-muted)"
        icon={fileKindIcon(kind, file.name)}
        size={16}
      />
      <span className="min-w-0 flex-1">
        <span
          className="block truncate font-medium text-(--text-strong) text-[12.5px] leading-[15px]"
          title={file.name}
        >
          {file.name}
        </span>
        <span className="block truncate text-(--text-muted) text-[11.5px] leading-[14px]">
          {t(fileKindLabel(kind, file.name))} ·{" "}
          {formatFileSize(file.sizeBytes, i18n.language)}
        </span>
      </span>
      <IconExternalLink
        aria-hidden="true"
        className="size-3.5 shrink-0 text-(--text-muted) max-sm:hidden"
      />
    </button>
  );
}

/**
 * One line of the card's story. What somebody wrote is a bubble beside their face; what happened to
 * the card is a single line with the mark of where it went.
 */
export function CardEvent({
  event,
  onOpenFile,
}: {
  event: BoardItemEvent;
  onOpenFile: (fileId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const when = (
    <time
      className="shrink-0 text-(--text-faint) text-[12px] tabular-nums leading-[15px]"
      dateTime={event.createdAt}
    >
      {eventTime(event.createdAt, i18n.language)}
    </time>
  );
  // A failure is said in the reader's language; everything else is what somebody wrote.
  const body =
    event.failureMessage?.[i18n.language.startsWith("pt") ? "pt-BR" : "en"] ??
    event.bodyMd;
  const name = event.actor.kind === "system" ? "Turno" : event.actor.name;
  const wrote =
    event.kind === "agent_comment" ||
    event.kind === "person_comment" ||
    event.kind === "changes_requested";
  if (wrote)
    return (
      <li className="flex gap-2.5" data-card-event={event.kind}>
        <span className="shrink-0">
          <AssigneeAvatar assignee={faceOf(event.actor)} size={22} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex items-baseline gap-1.5 text-[12.5px] leading-[15px]">
            <span className="truncate font-medium text-(--text-strong)">
              {name}
            </span>
            {event.kind === "changes_requested" ? (
              <span className="shrink-0 text-(--text-muted)">
                {t("asked for a change")}
              </span>
            ) : null}
            {when}
          </p>
          <div className="mt-1 flex flex-col gap-2 rounded-[8px] bg-(--bg-sunken) px-2.5 py-2 text-(--text-default) text-[13px] leading-[19px]">
            {body ? (
              event.actor.kind === "agent" ? (
                <div className="min-w-0 break-words [&_p]:my-0 [&_p+p]:mt-2">
                  <BotMarkdown>{body}</BotMarkdown>
                </div>
              ) : (
                <p className="whitespace-pre-wrap break-words">{body}</p>
              )
            ) : null}
            {event.attachments.map((file) => (
              <CardFile
                file={file}
                key={file.id}
                onOpen={() => onOpenFile(file.id)}
              />
            ))}
          </div>
        </div>
      </li>
    );
  const to = statusOf(event.toStatus);
  const what =
    event.kind === "created"
      ? t("created the task")
      : event.kind === "agent_started"
        ? t("started working")
        : event.kind === "approved"
          ? t("approved and completed")
          : t("moved it to {{status}}", {
              status: to ? t(STATUS_NAME[to]) : "",
            });
  const mark = event.kind === "agent_started" ? "in_progress" : to;
  return (
    <li
      className="flex min-h-[22px] items-center gap-2.5 text-[12.5px] leading-[15px]"
      data-card-event={event.kind}
    >
      <span className="grid size-[22px] shrink-0 place-items-center rounded-full bg-(--bg-muted) text-(--text-muted)">
        {event.kind === "created" || !mark ? (
          <IconPlus aria-hidden="true" className="size-[13px]" />
        ) : (
          <StatusIcon className="size-[13px]" status={mark} />
        )}
      </span>
      <span className="min-w-0 flex-1 break-words text-(--text-muted)">
        <span className="font-medium text-(--text-strong)">{name}</span> {what}
      </span>
      {when}
    </li>
  );
}
