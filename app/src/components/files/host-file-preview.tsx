import {
  IconAlertTriangle,
  IconChevronRight,
  IconDots,
  IconExternalLink,
  IconFileText,
  IconFolder,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FilePreviewBody } from "@/components/files/delivered-file-panel";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { invokeDesktop } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { fileKindOfAttachment } from "@/lib/files/delivered";
import { hostDiff } from "@/lib/files/host-diff";
import {
  type HostFilePreviewResponse,
  type HostFileTarget,
  hostFileName,
} from "@/lib/files/host-file";
import { cn } from "@/lib/utils";

/**
 * The person's preview of a file the agent read, edited or created (#664).
 *
 * IT IS A READ, NOT AN AGENT ACTION. The route checks the grant and the desktop checks it again;
 * this screen never asks for approval and never reads the agent's mode. A file the desktop no longer
 * has says so here, while the work block above keeps its place. The Mac menu (`open_host_file`,
 * `reveal_host_file`) is offered only inside Tauri and is a call the desktop will guard.
 */
export function HostFilePreview({ file }: { file: HostFileTarget }) {
  const { t } = useTranslation();
  const preview = useHostPreview(file);
  const [actionError, setActionError] = useState<string | null>(null);
  const name = hostFileName(file.path);
  const desktop = desktopShell() !== null;
  const data = preview.data;
  const relativePath =
    (data?.status === "ok" ? data.relativePath : undefined) ??
    file.relativePath ??
    file.path;
  /*
   * THE MAC MENU IS ONLY A MENU WHEN THE FILE CAN BE REACHED. A folder that is no longer shared and
   * a desktop that is not connected would both fail the desktop's own check; offering the items
   * there would promise an action the app knows cannot happen. A file that is gone keeps them:
   * "Show in Finder" still lands on its folder, and the desktop answers the rest.
   */
  const macActions =
    desktop &&
    !preview.isError &&
    data?.status !== "not_granted" &&
    data?.status !== "unavailable";

  const run = async (command: "open_host_file" | "reveal_host_file") => {
    setActionError(null);
    try {
      await invokeDesktop(command, {
        botId: file.botId,
        grantId: file.grantId,
        relativePath,
      });
    } catch {
      setActionError(t("Couldn't open this file. Try again."));
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <header className="flex min-w-0 items-start gap-2">
        <span className="mt-0.5 shrink-0 text-muted-foreground">
          <IconFileText aria-hidden className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="min-w-0 truncate font-medium text-sm" title={file.path}>
            {name}
          </p>
          <p
            className="min-w-0 truncate text-muted-foreground text-xs"
            title={relativePath}
          >
            {t("Read-only")} · {relativePath}
          </p>
        </div>
        {macActions ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={t("File actions")}
                  size="icon-sm"
                  variant="ghost"
                />
              }
            >
              <IconDots aria-hidden className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onClick={() => void run("open_host_file")}>
                <IconExternalLink aria-hidden className="size-4" />
                {t("Open in default app")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void run("reveal_host_file")}>
                <IconFolder aria-hidden className="size-4" />
                {t("Show in Finder")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </header>
      {actionError ? (
        <p className="text-destructive text-xs" role="alert">
          {actionError}
        </p>
      ) : null}

      {preview.isPending ? <PreviewSkeleton /> : null}
      {!preview.isPending && (!data || preview.isError) ? (
        <Notice
          message={t("Couldn't open this file. Try again.")}
          title={t("Couldn't open this file. Try again.")}
        />
      ) : null}
      {data?.status === "not_granted" ? (
        <Notice
          message={
            data.error ?? t("This folder is no longer shared with this agent.")
          }
          title={t("Outside the folder this agent can use")}
        />
      ) : null}
      {data?.status === "unavailable" ? (
        <Notice
          message={data.error ?? t("The computer isn't available.")}
          title={t("The computer isn't available.")}
        />
      ) : null}
      {data?.status === "binary" ? (
        <Notice
          message={t("This file has no preview.")}
          title={t("This file has no preview.")}
        />
      ) : null}
      {data?.status === "not_found" ? (
        <Notice
          message={t("This file is no longer in that folder.")}
          title={t("File not found")}
        />
      ) : null}

      {file.mode !== "read" && data?.status !== "not_granted" ? (
        <RecordedChange file={file} />
      ) : null}

      {data?.status === "ok" ? (
        file.mode === "read" ? (
          <TextPreview data={data} name={name} />
        ) : data.text.length > 0 ? (
          <details className="group rounded-lg border border-border">
            <summary className="flex cursor-pointer list-none items-center gap-1 px-3 py-2 text-muted-foreground text-xs hover:text-foreground">
              <IconChevronRight
                aria-hidden
                className="size-3 transition-transform group-open:rotate-90"
              />
              {t("Current file")}
            </summary>
            <div className="border-t border-border p-2">
              <TextPreview data={data} name={name} />
            </div>
          </details>
        ) : null
      ) : null}
    </div>
  );
}

function useHostPreview(file: HostFileTarget) {
  return useQuery({
    queryKey: [
      "host-file-preview",
      file.botId,
      file.grantId,
      file.path,
      file.startLine,
      file.lineCount,
    ] as const,
    queryFn: async (): Promise<HostFilePreviewResponse> => {
      const response = await fetch("/api/host-access/preview", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          botId: file.botId,
          grantId: file.grantId,
          path: file.path,
          ...(file.startLine === undefined
            ? {}
            : { startLine: file.startLine }),
          ...(file.lineCount === undefined
            ? {}
            : { lineCount: file.lineCount }),
        }),
      });
      const body = (await response
        .json()
        .catch(() => null)) as HostFilePreviewResponse | null;
      if (body && typeof body.status === "string") return body;
      return {
        status: response.status === 404 ? "not_found" : "unavailable",
      };
    },
    retry: false,
  });
}

function Notice({ title, message }: { title: string; message: string }) {
  return (
    <div className="flex gap-2 rounded-lg border border-border bg-muted/30 p-3">
      <IconAlertTriangle
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <div className="min-w-0">
        <p className="font-medium text-sm">{title}</p>
        <p className="mt-0.5 text-muted-foreground text-xs">{message}</p>
      </div>
    </div>
  );
}

function PreviewSkeleton() {
  const widths = [88, 81, 74, 67, 60, 53] as const;
  return (
    <div className="flex flex-col gap-2" aria-busy="true">
      {widths.map((width) => (
        <Skeleton
          className="h-3 motion-reduce:animate-none"
          key={width}
          style={{ width: `${width}%` }}
        />
      ))}
    </div>
  );
}

/** The kinds FilePreviewBody can draw from text alone; everything else is shown as code. */
function textKind(name: string): "markdown" | "html" | "code" {
  const kind = fileKindOfAttachment(name);
  return kind === "markdown" || kind === "html" ? kind : "code";
}

function TextPreview({
  data,
  name,
}: {
  data: Extract<HostFilePreviewResponse, { status: "ok" }>;
  name: string;
}) {
  const { t } = useTranslation();
  if (data.text === "" && (data.totalLines ?? 0) === 0)
    return (
      <p className="text-muted-foreground text-sm">{t("The file is empty.")}</p>
    );
  /*
   * THE WHOLE FILE GOES THROUGH THE SAME FilePreviewBody AS A DELIVERED FILE: markdown is rendered,
   * HTML is sandboxed and code gets the same highlighter. A read with a range does not: the range
   * has to keep the host's own line numbers and highlight it, and FilePreviewBody numbers from 1.
   */
  if (data.startLine === undefined) {
    return (
      <FilePreviewBody
        bytesUrl=""
        data={{
          id: name,
          name,
          size: data.bytes ?? 0,
          mimeType: "",
          kind: textKind(name),
          text: data.text,
          ...(data.truncated ? { truncated: true } : {}),
        }}
      />
    );
  }
  const lines = data.text.split("\n");
  const first = data.startLine;
  const highlightFrom = data.startLine;
  const highlightTo = data.endLine;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        className="max-h-[calc(100vh-16rem)] overflow-auto rounded-lg border border-border bg-muted/20 py-2"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: overflow regions need keyboard focus to scroll.
        tabIndex={0}
      >
        <div className="min-w-max font-mono text-[12px] leading-[18px]">
          {lines.map((line, index) => {
            const number = first + index;
            const highlighted =
              highlightFrom !== undefined &&
              highlightTo !== undefined &&
              number >= highlightFrom &&
              number <= highlightTo;
            return (
              <div
                className={cn("flex min-w-0", highlighted && "bg-muted/70")}
                key={number}
              >
                <span
                  aria-hidden
                  className="w-14 shrink-0 select-none pr-3 text-right text-(--text-faint)"
                >
                  {number}
                </span>
                <span className="whitespace-pre-wrap break-words pr-3 text-foreground">
                  {line || " "}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      {data.truncated ? (
        <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
          <IconAlertTriangle aria-hidden className="size-3.5" />
          {t("This preview is the first part of the file.")}
        </p>
      ) : null}
    </div>
  );
}

function RecordedChange({ file }: { file: HostFileTarget }) {
  const { t } = useTranslation();
  if (file.mode === "read") return null;
  const before = file.mode === "write" ? "" : (file.oldText ?? "");
  const after =
    file.mode === "write" ? (file.content ?? "") : (file.newText ?? "");
  if (
    file.mode === "edit" &&
    file.oldText === undefined &&
    file.newText === undefined
  )
    return null;
  const { rows, added, removed } = hostDiff(before, after);
  if (rows.length === 0) return null;
  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium text-muted-foreground text-xs">
          {t("Changes")}
        </p>
        <p className="flex items-center gap-1 font-mono text-xs">
          {added > 0 ? <span className="text-success">+{added}</span> : null}
          {removed > 0 ? (
            <span className="text-destructive">−{removed}</span>
          ) : null}
        </p>
      </div>
      <div className="overflow-auto rounded-lg border border-border py-1 font-mono text-[12px] leading-[18px]">
        {rows.map((row) => (
          <div
            className={cn(
              "whitespace-pre-wrap break-words px-2",
              row.kind === "add" && "bg-success/10",
              row.kind === "del" && "bg-destructive/10",
              row.kind === "same" && "text-muted-foreground",
              row.kind === "gap" && "text-muted-foreground",
            )}
            // A diff is read top to bottom and never reordered; the id is its position.
            key={row.id}
          >
            {row.kind === "add" ? "+" : row.kind === "del" ? "−" : " "}
            {row.text}
          </div>
        ))}
      </div>
    </section>
  );
}
