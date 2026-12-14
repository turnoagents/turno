import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import {
  type ComputerFileEntry,
  computerFileQueryOptions,
  computerFilesQueryOptions,
} from "@/lib/computers/queries";
import { icons } from "@/lib/icons";

/** A file size as a person reads it, or nothing for a folder. */
function sizeLabel(bytes: number | undefined): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

function nameOf(path: string): string {
  return path.split("/").filter(Boolean).at(-1) ?? path;
}

function parentOf(path: string): string | undefined {
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  return parts.length ? parts.join("/") : undefined;
}

/**
 * The Bot's workspace, read-only.
 *
 * The server's own governed routes are the source: list at `/files/list`, text at `/files/read`.
 * Both are `computer_*` actions, so a policy that denies a folder hides it here too; the screen has
 * no second, ungoverned path to the disk.
 */
export function ComputerFiles({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const [path, setPath] = useState<string | undefined>(undefined);
  const [open, setOpen] = useState<string | null>(null);
  const listing = useQuery(computerFilesQueryOptions(agentId, path));
  const file = useQuery({
    ...computerFileQueryOptions(agentId, open ?? ""),
    enabled: open !== null,
  });

  const entries = [...(listing.data?.entries ?? [])].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
    return nameOf(a.path).localeCompare(nameOf(b.path));
  });

  const openEntry = (entry: ComputerFileEntry) => {
    if (entry.kind === "folder") {
      setOpen(null);
      setPath(entry.path);
    } else {
      setOpen(entry.path);
    }
  };

  return (
    <div className="flex min-h-0 flex-col gap-3" data-testid="computer-files">
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <Icon icon={icons.computer.files} size={14} />
        <button
          className="truncate underline-offset-2 hover:underline"
          onClick={() => setPath(undefined)}
          type="button"
        >
          {t("Workspace")}
        </button>
        {path ? (
          <>
            <span aria-hidden>/</span>
            <span className="truncate text-foreground">{path}</span>
          </>
        ) : null}
        <Button
          aria-label={t("Refresh files")}
          className="ml-auto -my-1 h-6 px-2 text-xs"
          onClick={() => void listing.refetch()}
          size="sm"
          type="button"
          variant="ghost"
        >
          <Icon icon={icons.action.retry} size={14} />
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">
        {t("Read-only files from this agent's workspace.")}
      </p>

      {listing.isPending ? (
        <LoadingRows rows={3} />
      ) : listing.error ? (
        <LoadError
          message={listing.error.message}
          onRetry={() => void listing.refetch()}
          retrying={listing.isFetching}
        />
      ) : entries.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-center text-muted-foreground text-sm">
          {t("No files here yet.")}
        </p>
      ) : (
        <ul className="flex flex-col gap-1" data-testid="computer-file-list">
          {path ? (
            <li>
              <Button
                className="h-8 w-full justify-start px-2 text-muted-foreground"
                onClick={() => setPath(parentOf(path))}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("Up")}
              </Button>
            </li>
          ) : null}
          {entries.map((entry) => (
            <li key={`${entry.kind}:${entry.path}`}>
              <Button
                className="h-9 w-full justify-start gap-2 px-2 text-left text-sm"
                onClick={() => openEntry(entry)}
                size="sm"
                type="button"
                variant="ghost"
              >
                <Icon
                  className="text-muted-foreground"
                  icon={
                    entry.kind === "folder"
                      ? icons.computer.files
                      : icons.computer.file
                  }
                  size={16}
                />
                <span className="min-w-0 flex-1 truncate">
                  {nameOf(entry.path)}
                </span>
                {entry.kind === "file" ? (
                  <span className="shrink-0 text-muted-foreground text-xs">
                    {sizeLabel(entry.bytes)}
                  </span>
                ) : null}
              </Button>
            </li>
          ))}
        </ul>
      )}

      {listing.data?.truncated ? (
        <p className="text-muted-foreground text-xs">
          {t("Only the first files are shown.")}
        </p>
      ) : null}

      <Dialog
        onOpenChange={(next) => {
          if (!next) setOpen(null);
        }}
        open={open !== null}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{open ? nameOf(open) : t("File")}</DialogTitle>
            <DialogDescription>{open}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {file.isPending ? (
              <LoadingRows rows={3} />
            ) : file.error ? (
              <LoadError
                message={file.error.message}
                onRetry={() => void file.refetch()}
                retrying={file.isFetching}
              />
            ) : file.data ? (
              <>
                <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-3 font-mono text-xs leading-relaxed">
                  {file.data.text}
                </pre>
                {file.data.truncated ? (
                  <p className="text-muted-foreground text-xs">
                    {t("The file is longer than this preview.")}
                  </p>
                ) : null}
              </>
            ) : null}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </div>
  );
}
