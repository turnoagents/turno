import { IconCircleCheck, IconUpload, IconX } from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import {
  type DragEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { GoogleDriveMark } from "@/components/knowledge/google-drive-mark";
import { Button } from "@/components/ui/button";
import { knowledgeErrorText } from "@/lib/knowledge/errors";
import { uploadKnowledgeDocumentMutationOptions } from "@/lib/knowledge/mutations";
import {
  KNOWLEDGE_MAX_UPLOAD_BYTES,
  type KnowledgeDocument,
} from "@/lib/knowledge/types";
import { newId } from "@/lib/new-id";
import { queryClient } from "@/query-client";

type Upload = {
  id: string;
  name: string;
  progress: number;
  status: "sending" | "sent" | "error";
  error?: string;
};

type Rejection = { id: string; name: string; reason: string };

const ALLOWED_MIME = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/csv",
  "text/plain",
  "text/markdown",
]);

const ALLOWED_NAME = /\.(pdf|docx|xlsx|csv|txt|md)$/i;

/**
 * Drop files or choose them. The screen refuses the format and the size before the bytes leave,
 * shows each file's progress, and keeps a refused file's reason on screen instead of dropping it.
 * The server is still the authority on limits; its refusal lands on the same row.
 */
export function UploadArea({
  baseId,
  canManage,
  empty = false,
  inputRef,
  onDrive,
  onUploaded,
}: {
  baseId: string;
  canManage: boolean;
  /** An empty collection: the whole page is the drop area (Figma 188:331978). */
  empty?: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onDrive: () => void;
  onUploaded?: (document: KnowledgeDocument) => void;
}) {
  const { t } = useTranslation();
  const [dragging, setDragging] = useState(false);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [rejections, setRejections] = useState<Rejection[]>([]);
  const upload = useMutation(
    uploadKnowledgeDocumentMutationOptions(queryClient),
  );
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const activeTimers = timers.current;
    return () => {
      for (const timer of activeTimers.values()) {
        clearTimeout(timer);
      }
      activeTimers.clear();
    };
  }, []);

  if (!canManage) return null;

  const removeLater = (id: string) => {
    const timer = setTimeout(() => {
      setUploads((current) => current.filter((row) => row.id !== id));
      timers.current.delete(id);
    }, 1_200);
    timers.current.set(id, timer);
  };

  const update = (id: string, patch: Partial<Upload>) => {
    setUploads((current) =>
      current.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  };

  const reasonFor = (file: File): string | null => {
    const named = ALLOWED_NAME.test(file.name);
    if (!named && !ALLOWED_MIME.has(file.type)) {
      return t(
        "That format isn't accepted. Use PDF, Word, Excel, CSV, text or Markdown.",
      );
    }
    if (file.size > KNOWLEDGE_MAX_UPLOAD_BYTES) {
      return t("The file is over 20 MB. Split or compress it before sending.");
    }
    if (file.size === 0) return t("The file is empty.");
    return null;
  };

  const accept = (files: readonly File[]) => {
    const rejected: Rejection[] = [];
    for (const file of files) {
      const reason = reasonFor(file);
      if (reason) {
        rejected.push({ id: newId(), name: file.name, reason });
        continue;
      }
      const id = newId();
      setUploads((current) => [
        ...current,
        { id, name: file.name, progress: 0, status: "sending" },
      ]);
      upload.mutate(
        {
          baseId,
          file,
          onProgress: (fraction) =>
            update(id, { progress: Math.min(1, Math.max(0, fraction)) }),
        },
        {
          onSuccess: (document) => {
            update(id, { progress: 1, status: "sent" });
            removeLater(id);
            onUploaded?.(document);
          },
          onError: (reason) => {
            const code =
              typeof reason === "object" && reason !== null && "code" in reason
                ? String((reason as { code: unknown }).code)
                : null;
            update(id, {
              status: "error",
              error: knowledgeErrorText(
                code,
                reason instanceof Error ? reason.message : null,
              ),
            });
          },
        },
      );
    }
    if (rejected.length > 0)
      setRejections((current) => [...current, ...rejected]);
  };

  const drop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    accept([...event.dataTransfer.files]);
  };

  return (
    <section aria-label={t("Send documents")} className="@container">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the drop target is a region; its buttons are the controls. */}
      <div
        className="rounded-xl border border-border border-dashed bg-muted/15 p-4 transition-colors data-[dragging=true]:border-primary data-[dragging=true]:bg-primary/5"
        data-dragging={dragging}
        onDragEnter={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(event) => {
          event.preventDefault();
          setDragging(false);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={drop}
      >
        {empty ? (
          <div className="flex min-h-[200px] flex-col items-center justify-center gap-1 px-4 text-center @xl:min-h-[218px]">
            <b className="font-medium text-(--text-strong) text-[13px]">
              {t("Drag files or choose them on your computer")}
            </b>
            <p className="text-(--text-muted) text-xs leading-relaxed">
              {t(
                "PDF, Word, Excel, CSV, text and Markdown, up to 20 MB each. The agent cites the source.",
              )}
            </p>
            <button
              className="font-medium text-(--text-strong) text-xs underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => inputRef.current?.click()}
              type="button"
            >
              {t("Choose files")}
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-3 @xl:flex-row @xl:items-center">
            <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
              <IconUpload aria-hidden="true" className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <b className="block text-sm">
                {t("Drag files or choose them on your computer")}
              </b>
              <p className="mt-0.5 text-muted-foreground text-xs leading-relaxed">
                {t(
                  "PDF, Word, Excel, CSV, text and Markdown, up to 20 MB each.",
                )}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              <Button
                onClick={() => inputRef.current?.click()}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("Choose files")}
              </Button>
              <Button
                onClick={onDrive}
                size="sm"
                title={t("Bring from Google Drive")}
                type="button"
                variant="outline"
              >
                <GoogleDriveMark />
                {t("Bring from Google Drive")}
              </Button>
            </div>
          </div>
        )}
        <input
          accept=".pdf,.docx,.xlsx,.csv,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,text/plain,text/markdown"
          className="sr-only"
          multiple
          onChange={(event) => {
            accept([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
          ref={inputRef}
          type="file"
        />
      </div>

      {rejections.length > 0 ? (
        <div
          className="mt-3 flex items-start gap-2 rounded-lg border border-destructive border-dashed p-3"
          role="alert"
        >
          <div className="min-w-0 flex-1">
            {rejections.map((file) => (
              <p className="text-destructive text-sm" key={file.id}>
                <span className="font-medium">{file.name}</span>: {file.reason}
              </p>
            ))}
          </div>
          <button
            aria-label={t("Dismiss these refusals")}
            className="-m-1 shrink-0 rounded p-1 text-destructive/70 hover:text-destructive"
            onClick={() => setRejections([])}
            type="button"
          >
            <IconX className="size-4" />
          </button>
        </div>
      ) : null}

      {uploads.length > 0 ? (
        <div className="mt-3 flex flex-col gap-2">
          {uploads.map((row) => (
            <div
              className="flex items-center gap-3 rounded-lg border border-border px-3 py-2"
              key={row.id}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <b className="truncate font-medium text-sm">{row.name}</b>
                  <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                    {row.status === "sent"
                      ? t("Sent")
                      : row.status === "error"
                        ? t("Failed")
                        : `${Math.round(row.progress * 100)}%`}
                  </span>
                </div>
                {row.status === "error" ? (
                  <p className="mt-0.5 text-destructive text-xs" role="alert">
                    {row.error}
                  </p>
                ) : (
                  <div
                    aria-label={t("Upload progress")}
                    aria-valuemax={100}
                    aria-valuemin={0}
                    aria-valuenow={Math.round(row.progress * 100)}
                    className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted"
                    role="progressbar"
                  >
                    <div
                      className="h-full rounded-full bg-primary transition-[width] duration-200"
                      style={{ width: `${row.progress * 100}%` }}
                    />
                  </div>
                )}
              </div>
              {row.status === "sent" ? (
                <IconCircleCheck
                  aria-hidden="true"
                  className="size-4 shrink-0 text-success"
                />
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
