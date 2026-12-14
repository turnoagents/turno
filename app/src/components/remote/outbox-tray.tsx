/**
 * Pending messages written on the phone while the paired computer is asleep.
 *
 * Shown above the composer in the open conversation so the person can see what is waiting, edit or
 * remove an item before the computer wakes up, or retry a failed handoff.
 */
import { IconCheck, IconPencil, IconRefresh, IconX } from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { RemoteOutboxEntry } from "@/lib/remote/outbox";

export function RemoteOutboxTray({
  entries,
  onEdit,
  onRemove,
  onRetry,
}: {
  entries: readonly RemoteOutboxEntry[];
  onEdit: (id: string, text: string) => void;
  onRemove: (id: string) => void;
  onRetry: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState("");

  if (entries.length === 0) return null;

  const commitEdit = (id: string) => {
    const trimmed = draftText.trim();
    if (!trimmed) return;
    onEdit(id, trimmed);
    setEditingId(null);
    setDraftText("");
  };

  return (
    <div
      className="mb-2 flex flex-col gap-1.5 rounded-2xl border border-border bg-muted/40 px-3 py-2"
      data-slot="remote-outbox-tray"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {t("Waiting for computer")}
        </span>
        <span className="text-xs text-muted-foreground">{entries.length}</span>
      </div>
      <ul className="flex flex-col gap-1.5">
        {entries.map((entry) => {
          const isEditing = editingId === entry.id;
          return (
            <li
              key={entry.id}
              className="flex items-start justify-between gap-2 rounded-xl bg-background/80 px-2.5 py-2 text-sm"
            >
              <div className="min-w-0 flex-1">
                {isEditing ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      aria-label={t("Edit message")}
                      className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground"
                      onChange={(event) => setDraftText(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          commitEdit(entry.id);
                        } else if (event.key === "Escape") {
                          setEditingId(null);
                        }
                      }}
                      type="text"
                      value={draftText}
                    />
                    <Button
                      aria-label={t("Save")}
                      onClick={() => commitEdit(entry.id)}
                      size="icon-xs"
                      type="button"
                      variant="ghost"
                    >
                      <IconCheck className="size-3.5" />
                    </Button>
                    <Button
                      aria-label={t("Cancel")}
                      onClick={() => setEditingId(null)}
                      size="icon-xs"
                      type="button"
                      variant="ghost"
                    >
                      <IconX className="size-3.5" />
                    </Button>
                  </div>
                ) : (
                  <>
                    <p className="break-words text-foreground">{entry.text}</p>
                    {entry.status === "sending" ? (
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {t("Sending now…")}
                      </p>
                    ) : entry.status === "failed" ? (
                      <p
                        className="mt-0.5 text-xs text-destructive"
                        role="alert"
                      >
                        {entry.error || t("Couldn't send this message.")}
                      </p>
                    ) : (
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {t("Will send when your computer wakes up.")}
                      </p>
                    )}
                  </>
                )}
              </div>
              {!isEditing && entry.status !== "sending" ? (
                <div className="flex shrink-0 items-center gap-1">
                  {entry.status === "failed" ? (
                    <Button
                      aria-label={t("Try again")}
                      onClick={() => onRetry(entry.id)}
                      size="icon-xs"
                      type="button"
                      variant="ghost"
                    >
                      <IconRefresh className="size-3.5" />
                    </Button>
                  ) : (
                    <Button
                      aria-label={t("Edit")}
                      onClick={() => {
                        setEditingId(entry.id);
                        setDraftText(entry.text);
                      }}
                      size="icon-xs"
                      type="button"
                      variant="ghost"
                    >
                      <IconPencil className="size-3.5" />
                    </Button>
                  )}
                  <Button
                    aria-label={t("Remove")}
                    onClick={() => onRemove(entry.id)}
                    size="icon-xs"
                    type="button"
                    variant="ghost"
                  >
                    <IconX className="size-3.5" />
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
