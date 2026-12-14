import { IconCheck, IconCopy } from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { folderPathDisplay } from "@/lib/folders/path";

/**
 * The approved folder's real path, under its name (#206).
 *
 * A path is read from both ends: the root says which folder on the computer this is, and the last
 * segment says which folder. The middle is cut, the whole string is the title, and the copy button
 * gives the person the exact path to paste into a terminal.
 */
export function FolderPath({ path }: { path: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const { head, tail } = folderPathDisplay(path);

  return (
    <div className="mt-0.5 flex min-w-0 items-center gap-1">
      <span
        className="flex min-w-0 items-center text-muted-foreground text-xs"
        title={path}
      >
        <span className="truncate">{head}</span>
        {tail ? <span className="shrink-0">…{tail}</span> : null}
      </span>
      <Button
        aria-label={t("Copy folder path")}
        className="size-6 shrink-0"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(path);
            setCopied(true);
            setTimeout(() => setCopied(false), 1_500);
          } catch {
            // The path stays selectable; a browser without clipboard access is not an error card.
          }
        }}
        size="icon"
        type="button"
        variant="ghost"
      >
        {copied ? (
          <IconCheck aria-hidden className="size-3.5" />
        ) : (
          <IconCopy aria-hidden className="size-3.5" />
        )}
      </Button>
    </div>
  );
}
