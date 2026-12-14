import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { GoogleDriveMark } from "@/components/knowledge/google-drive-mark";
import { KnowledgeNote } from "@/components/knowledge/status";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { knowledgeErrorText } from "@/lib/knowledge/errors";
import {
  estimateEmbeddingCostUsd,
  formatKnowledgeBytes,
  formatUsd,
} from "@/lib/knowledge/format";
import { importDriveKnowledgeMutationOptions } from "@/lib/knowledge/mutations";
import { knowledgeDrivePreviewQueryOptions } from "@/lib/knowledge/queries";
import type { KnowledgeDriveImportResult } from "@/lib/knowledge/types";
import { queryClient } from "@/query-client";

/** The folder id inside a Drive link, or the id itself when somebody pastes one. */
export function driveFolderId(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const linked = /\/folders\/([A-Za-z0-9_-]+)/.exec(trimmed);
  if (linked?.[1]) return linked[1];
  if (/^[A-Za-z0-9_-]{10,}$/.test(trimmed)) return trimmed;
  return null;
}

/**
 * Bringing a Drive folder into a base, in the column beside the collection (Figma 188:330809; a
 * sheet from the bottom on a phone, 188:351688). The folder is confirmed against the server before
 * anything enters; its files come checked, so "Bring the N chosen" brings them all unless the person
 * unticks some, and "Bring the whole folder" takes the folder as it is. While the preview route is
 * not in the deployment, the notice is generic and the import still works.
 */
export function DriveImportColumn({
  baseId,
  onClose,
  onImported,
}: {
  baseId: string;
  onClose: () => void;
  onImported: (result: KnowledgeDriveImportResult) => void;
}) {
  const { t, i18n } = useTranslation();
  const [link, setLink] = useState("");
  const [folderId, setFolderId] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const preview = useQuery({
    ...knowledgeDrivePreviewQueryOptions(baseId, folderId),
    enabled: folderId.length > 0,
  });
  const importDrive = useMutation(
    importDriveKnowledgeMutationOptions(queryClient),
  );

  const errorCode =
    preview.error &&
    typeof preview.error === "object" &&
    "code" in preview.error &&
    typeof (preview.error as { code: unknown }).code === "string"
      ? (preview.error as { code: string }).code
      : null;
  const status = (preview.error as { status?: number } | null)?.status;
  const unavailable =
    preview.isError &&
    (errorCode === "knowledge.not_found" ||
      errorCode === "request_failed" ||
      errorCode === "knowledge.internal" ||
      status === 404 ||
      status === 405 ||
      status === 501 ||
      status === 503);
  const notConnected = errorCode === "drive_not_connected";

  const files =
    preview.data?.files.filter(
      (file) => file.kind === "file" && file.supported,
    ) ?? [];
  // Every file comes ticked; the person unticks what should stay out.
  const chosen = selected ?? new Set(files.map((file) => file.id));
  const bytes = preview.data?.bytes ?? 0;
  const cost =
    !preview.data?.truncated && files.length > 20
      ? estimateEmbeddingCostUsd(bytes)
      : null;

  const confirmFolder = () => {
    const id = driveFolderId(link);
    if (!id) {
      setLinkError(
        t(
          "Paste a Google Drive folder link, such as drive.google.com/drive/folders/…",
        ),
      );
      return;
    }
    setLinkError(null);
    setFolderId(id);
    setSelected(null);
  };

  const submit = (drive: { folderId: string } | { fileIds: string[] }) => {
    if (importDrive.isPending) return;
    setError(null);
    importDrive.mutate(
      { baseId, drive },
      {
        onSuccess: (result) => {
          onImported(result);
          onClose();
        },
        onError: (reason) => {
          const code =
            typeof reason === "object" && reason !== null && "code" in reason
              ? String((reason as { code: unknown }).code)
              : null;
          setError(
            knowledgeErrorText(
              code,
              reason instanceof Error ? reason.message : null,
            ),
          );
        },
      },
    );
  };

  const ready = folderId.length > 0 && !notConnected && !preview.isPending;
  const pickedSome = preview.isSuccess && files.length > 0;
  const canImport =
    ready &&
    !importDrive.isPending &&
    (pickedSome ? chosen.size > 0 : preview.isSuccess || unavailable);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
        <p className="text-[13px] text-muted-foreground leading-4">
          {t(
            "Paste a folder link. Only files you can already open are brought in.",
          )}
        </p>
        <Field>
          <FieldLabel htmlFor="knowledge-drive-link">
            {t("Folder link")}
          </FieldLabel>
          <Input
            autoFocus
            id="knowledge-drive-link"
            onChange={(event) => {
              setLink(event.target.value);
              setFolderId("");
              setLinkError(null);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") confirmFolder();
            }}
            placeholder="drive.google.com/drive/folders/…"
            value={link}
          />
          {linkError ? (
            <p className="text-destructive text-sm" role="alert">
              {linkError}
            </p>
          ) : null}
        </Field>
        <div>
          <Button
            onClick={confirmFolder}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("Check the folder")}
          </Button>
        </div>

        {preview.isPending && folderId ? (
          <p className="text-muted-foreground text-sm" role="status">
            {t("Checking the folder…")}
          </p>
        ) : null}

        {notConnected ? (
          <KnowledgeNote tone="warn">
            <span className="block">
              {t(
                "Connect Google Drive in Connections before bringing a folder.",
              )}
            </span>
            <Button
              className="mt-2 flex w-fit"
              render={<a href="/connections" />}
              size="sm"
              variant="outline"
            >
              {t("Connections")}
            </Button>
          </KnowledgeNote>
        ) : null}

        {preview.data ? (
          <>
            <div className="flex items-start gap-3 rounded-[10px] border border-border px-3.5 py-3">
              <GoogleDriveMark className="mt-0.5" />
              <div className="min-w-0">
                <b className="block font-semibold text-(--text-strong) text-[13px]">
                  {t("Google Drive folder")}
                </b>
                <p className="text-[12px] text-muted-foreground">
                  {t("{{count}} files · {{size}}", {
                    count: files.length,
                    size: formatKnowledgeBytes(bytes, i18n.language),
                  })}
                  {preview.data.truncated
                    ? ` · ${t("the first files only")}`
                    : ""}
                </p>
              </div>
            </div>
            {cost !== null ? (
              <KnowledgeNote>
                {t(
                  "Preparing this folder uses your OpenAI account to turn it into search, and costs about {{cost}}. It is an estimate; the real value appears in Settings › Usage.",
                  { cost: formatUsd(cost, i18n.language) },
                )}
              </KnowledgeNote>
            ) : null}
            {files.length > 0 ? (
              <fieldset className="overflow-hidden rounded-[10px] border border-border">
                <legend className="sr-only">{t("Files to bring")}</legend>
                <div className="max-h-[320px] overflow-y-auto">
                  {files.map((file) => (
                    // biome-ignore lint/a11y/noLabelWithoutControl: the Checkbox inside is the control.
                    <label
                      className="flex h-[37px] cursor-pointer items-center gap-3 border-border border-b px-3 last:border-b-0 hover:bg-(--bg-hover)"
                      key={file.id}
                    >
                      <Checkbox
                        aria-label={file.name}
                        checked={chosen.has(file.id)}
                        onCheckedChange={(checked) => {
                          const next = new Set(chosen);
                          if (checked === true) next.add(file.id);
                          else next.delete(file.id);
                          setSelected(next);
                        }}
                      />
                      <span className="min-w-0 flex-1 truncate text-(--text-strong) text-[13px]">
                        {file.name}
                      </span>
                      <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">
                        {file.sizeBytes === null
                          ? ""
                          : formatKnowledgeBytes(file.sizeBytes, i18n.language)}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null}
            {pickedSome ? (
              <button
                className="w-fit text-(--text-strong) text-[13px] underline underline-offset-2 disabled:opacity-50"
                disabled={!canImport}
                onClick={() => submit({ folderId })}
                type="button"
              >
                {t("Bring the whole folder")}
              </button>
            ) : null}
          </>
        ) : null}

        {unavailable ? (
          <KnowledgeNote tone="warn">
            {t(
              "The folder preview is not available here yet. The import still works; the files enter one by one and you can delete what you do not want later.",
            )}
          </KnowledgeNote>
        ) : null}

        {preview.isError && !unavailable && !notConnected ? (
          <p className="text-destructive text-sm" role="alert">
            {knowledgeErrorText(errorCode, preview.error?.message)}
          </p>
        ) : null}

        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-end gap-4 border-border border-t px-5 py-3 max-sm:flex-col max-sm:items-stretch">
        <p className="min-w-0 flex-1 text-[12px] text-muted-foreground leading-[15px]">
          {t(
            "Big folders enter little by little: you can close this and follow the state in the base. You can delete anything you do not want afterwards.",
          )}
        </p>
        <Button
          disabled={!canImport}
          onClick={() =>
            submit(pickedSome ? { fileIds: [...chosen] } : { folderId })
          }
          type="button"
        >
          {pickedSome
            ? t("Bring the {{count}} chosen", { count: chosen.size })
            : t("Bring the files")}
        </Button>
      </div>
    </div>
  );
}
