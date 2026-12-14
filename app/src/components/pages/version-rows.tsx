/** The rows of a history, a page's or a board's: what changed, who and when, and the way back. */
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type VersionRow = {
  id: string;
  version: number;
  title: string;
  details: string;
  current: boolean;
};

export function VersionRows({
  rows,
  onRestore,
  restoring,
}: {
  rows: readonly VersionRow[];
  onRestore: (version: number) => void;
  restoring: boolean;
}) {
  const { t } = useTranslation();
  return rows.map((row) => (
    <li
      className={cn(
        "flex items-start gap-2.5 rounded-lg p-2",
        row.current && "bg-(--bg-selected)",
      )}
      key={row.id}
    >
      <span className="w-[34px] shrink-0 text-(--text-muted) text-[12px] leading-4 tabular-nums">
        v{row.version}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-(--text-strong) text-[13px] leading-4">
          {row.title}
        </span>
        <span className="mt-0.5 block truncate text-(--text-muted) text-[12px] leading-[15px]">
          {row.details}
        </span>
      </span>
      {row.current ? (
        <span className="shrink-0 text-(--text-muted) text-[12px] leading-4">
          {t("Current")}
        </span>
      ) : (
        <Button
          className="h-[26px] shrink-0 px-[9px] text-[12.5px]"
          disabled={restoring}
          onClick={() => onRestore(row.version)}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("Restore")}
        </Button>
      )}
    </li>
  ));
}
