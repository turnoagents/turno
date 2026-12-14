import {
  IconCheck,
  IconClock,
  IconPaperclip,
  IconPencil,
  IconX,
} from "@tabler/icons-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { QueuedMessage } from "./queue";

/**
 * What waits behind the turn, as a tray just above the composer (#454 part B).
 *
 * OUT OF THE PILL AND OUT OF THE CONVERSATION. The queue is the person's own words waiting to run,
 * not a log entry and not a state of the box: it sits between the two, right-aligned with the pill,
 * and the conversation keeps its full width above it. Each line is the message's own bubble, dashed
 * to say it has not run yet, with the clock and the take-back to its left.
 *
 * THREE AT MOST, THEN A COUNT. A long queue would otherwise push the composer down the screen; the
 * fourth message and beyond are behind "mais N", which opens the whole list inside a short
 * scrolling panel (at most 30% of the screen). The take-back stays on every one of them, in both
 * places, for the same reason it was on the old line: the bubble is what the person is looking at
 * when they decide it was a mistake.
 *
 * In team conversations, every member sees the shared server queue, but Edit, Retry and Remove are
 * shown only on items authored by the current person; other members' items display the author's
 * name instead.
 */
export function QueueTray({
  queued,
  onRemove,
  onEdit,
  onRetry,
  currentUserId,
  error,
}: {
  queued: readonly QueuedMessage[];
  onRemove?: (id: string) => void;
  onEdit?: (id: string, nextText: string) => void;
  onRetry?: (id: string) => void;
  currentUserId?: string | null;
  error?: string | null;
}) {
  const { t } = useTranslation();
  const reduce = useReducedMotion();
  if (queued.length === 0 && !error) return null;
  const visible = queued.slice(0, 3);
  const more = queued.length - visible.length;
  return (
    <div
      className="mb-3 flex flex-col items-end gap-2 pr-1"
      data-slot="queue-tray"
    >
      {error ? (
        <p
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-destructive text-xs"
          data-slot="queue-error"
          role="alert"
        >
          {t("Queue paused: {{reason}}", { reason: error })}
        </p>
      ) : null}
      <ul
        aria-label={t("Queued")}
        className="flex w-full min-w-0 flex-col items-end gap-2"
      >
        <AnimatePresence initial={false}>
          {visible.map((message) => (
            <motion.li
              animate={{ opacity: 1, transform: "translateY(0px)" }}
              className="flex min-w-0 max-w-full items-center justify-end gap-2"
              data-testid="queued-message"
              exit={{
                opacity: 0,
                transform: reduce ? "none" : "translateY(4px)",
              }}
              initial={false}
              key={message.id}
              transition={{ duration: reduce ? 0.12 : 0.18 }}
            >
              <QueueStatus
                currentUserId={currentUserId}
                message={message}
                onEdit={onEdit}
                onRemove={onRemove}
                onRetry={onRetry}
                positioning="tray"
              />
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
      {more > 0 ? (
        <Popover>
          <PopoverTrigger
            render={
              <button
                className="rounded-md px-1 py-0.5 text-(--text-muted) text-caption underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                data-slot="queue-more"
                type="button"
              >
                {t("{{count}} more", { count: more })}
              </button>
            }
          />
          <PopoverContent
            align="end"
            className="max-h-[30dvh] w-auto min-w-[260px] max-w-[340px] overflow-y-auto"
            side="top"
            sideOffset={8}
          >
            <PopoverTitle className="sr-only">{t("Queued")}</PopoverTitle>
            <ul
              aria-label={t("Queued")}
              className="flex min-w-0 flex-col gap-2"
              data-slot="queue-list"
            >
              {queued.map((message) => (
                <li
                  className="flex min-w-0 items-center justify-end gap-2"
                  key={message.id}
                >
                  <QueueStatus
                    currentUserId={currentUserId}
                    message={message}
                    onEdit={onEdit}
                    onRemove={onRemove}
                    onRetry={onRetry}
                  />
                </li>
              ))}
            </ul>
          </PopoverContent>
        </Popover>
      ) : null}
    </div>
  );
}

function QueueStatus({
  message,
  onRemove,
  onEdit,
  onRetry,
  currentUserId,
  positioning,
}: {
  message: QueuedMessage;
  onRemove?: (id: string) => void;
  onEdit?: (id: string, nextText: string) => void;
  onRetry?: (id: string) => void;
  currentUserId?: string | null;
  positioning?: "tray";
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.text);
  const attachments = message.attachments.length;
  const what =
    message.text.trim() ||
    (attachments === 1
      ? t("1 attachment")
      : t("{{count}} attachments", { count: attachments }));

  const isOwn =
    !message.userId || !currentUserId || message.userId === currentUserId;
  const canMutate = isOwn && message.state !== "sending";

  const commitEdit = () => {
    const trimmed = draft.trim();
    if (!trimmed && attachments === 0) return;
    onEdit?.(message.id, draft);
    setEditing(false);
  };

  return (
    <>
      <span className="flex shrink-0 items-center gap-1 text-(--text-muted) text-caption">
        <IconClock aria-hidden className="size-3" stroke={1.75} />
        <span>
          {!isOwn && message.authorName
            ? message.authorName
            : message.state === "sending"
              ? t("Sending")
              : t("Queued")}
        </span>
        {canMutate && message.lastError && onRetry && !editing ? (
          <button
            aria-label={t("Try again")}
            className="rounded-md px-1.5 py-0.5 font-medium text-foreground underline-offset-2 outline-none hover:bg-muted hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            data-slot="queue-retry"
            onClick={() => onRetry(message.id)}
            type="button"
          >
            {t("Try again")}
          </button>
        ) : null}
        {canMutate && onEdit && !editing ? (
          <button
            aria-label={t("Edit queued message: {{what}}", { what })}
            className="relative grid size-7 place-items-center rounded-md outline-none after:absolute after:-inset-2 after:content-[''] hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => {
              setDraft(message.text);
              setEditing(true);
            }}
            type="button"
          >
            <IconPencil aria-hidden className="size-3.5" stroke={1.75} />
          </button>
        ) : null}
        {canMutate && onRemove ? (
          <button
            aria-label={t("Remove queued message: {{what}}", { what })}
            className="relative grid size-7 place-items-center rounded-md outline-none after:absolute after:-inset-2 after:content-[''] hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onRemove(message.id)}
            type="button"
          >
            <IconX aria-hidden className="size-3.5" stroke={1.75} />
          </button>
        ) : null}
      </span>
      <div
        className={cn(
          "relative min-w-0 rounded-lg px-3 py-1.5 text-(--text-muted)! text-body",
          positioning === "tray"
            ? "max-w-[246px] min-[640px]:max-w-[480px]"
            : "max-w-[220px]",
        )}
        data-slot="queued-bubble"
      >
        <svg
          aria-hidden
          className="pointer-events-none absolute inset-0 size-full overflow-visible text-(--border-strong)"
          fill="none"
        >
          <rect
            height="100%"
            rx="12"
            stroke="currentColor"
            strokeDasharray="4 3"
            strokeWidth="1"
            width="100%"
            x="0.5"
            y="0.5"
          />
        </svg>
        {editing ? (
          <div className="flex items-center gap-1.5">
            <input
              aria-label={t("Edit queued message: {{what}}", { what })}
              className="min-w-0 flex-1 bg-transparent text-foreground outline-none"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitEdit();
                } else if (event.key === "Escape") {
                  setEditing(false);
                }
              }}
              type="text"
              value={draft}
            />
            <button
              aria-label={t("Save")}
              className="grid size-6 place-items-center rounded hover:bg-muted hover:text-foreground"
              onClick={commitEdit}
              type="button"
            >
              <IconCheck aria-hidden className="size-3.5" stroke={1.75} />
            </button>
            <button
              aria-label={t("Cancel")}
              className="grid size-6 place-items-center rounded hover:bg-muted hover:text-foreground"
              onClick={() => setEditing(false)}
              type="button"
            >
              <IconX aria-hidden className="size-3.5" stroke={1.75} />
            </button>
          </div>
        ) : (
          <div className="relative flex min-w-0 items-center gap-2">
            {message.text ? (
              <span className="line-clamp-2 min-w-0 break-words">
                {message.text}
              </span>
            ) : null}
            {attachments > 0 ? (
              <span
                aria-label={
                  attachments === 1
                    ? t("1 attachment")
                    : t("{{count}} attachments", { count: attachments })
                }
                className="inline-flex shrink-0 items-center gap-0.5 text-caption"
                role="img"
              >
                <IconPaperclip aria-hidden className="size-3.5" stroke={1.75} />
                {attachments}
              </span>
            ) : null}
          </div>
        )}
      </div>
    </>
  );
}
