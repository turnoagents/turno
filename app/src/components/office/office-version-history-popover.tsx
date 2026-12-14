import { IconHistory } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { OfficeVersionEntry } from "@/lib/office/view";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

export interface OfficeVersionHistoryPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  versions: OfficeVersionEntry[];
  currentVersion: number;
  currentUserId?: string;
  activeDiffVersionNumber: number | null;
  canEdit: boolean;
  isLoading?: boolean;
  isRestoring?: boolean;
  onShowChanges: (versionNumber: number) => void;
  onRestoreVersion: (versionNumber: number) => void;
  children: React.ReactElement;
}

/**
 * Floating Version History Popover (#359) matching
 * `figma/codigo/historico-de-versoes-aberto-1440-claro-pt.figma.txt`.
 */
export function OfficeVersionHistoryPopover({
  open,
  onOpenChange,
  versions,
  currentVersion,
  currentUserId,
  activeDiffVersionNumber,
  canEdit,
  isLoading = false,
  isRestoring = false,
  onShowChanges,
  onRestoreVersion,
  children,
}: OfficeVersionHistoryPopoverProps) {
  const { t } = useTranslation();

  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger render={children} />
      <PopoverContent
        align="end"
        className="w-80 rounded-xl border border-border bg-(--bg-surface) p-2 shadow-lg"
        data-slot="office-version-history-popover"
        side="bottom"
        sideOffset={8}
      >
        <div className="flex items-center gap-2 px-2 pt-1 pb-1.5">
          <IconHistory
            aria-hidden="true"
            className="size-4 shrink-0 text-(--text-default)"
          />
          <h2 className="font-semibold text-(--text-strong) text-[13px]">
            {t("Version history")}
          </h2>
        </div>

        <div className="max-h-[380px] space-y-0.5 overflow-y-auto">
          {isLoading ? (
            <div className="space-y-2 p-2">
              <div className="h-14 animate-pulse rounded-lg bg-muted" />
              <div className="h-14 animate-pulse rounded-lg bg-muted" />
            </div>
          ) : versions.length === 0 ? (
            <p className="px-2 py-4 text-center text-(--text-muted) text-xs">
              {t("No versions recorded yet.")}
            </p>
          ) : (
            versions.map((v) => {
              const isShowingChanges =
                activeDiffVersionNumber === v.versionNumber;
              const isCurrentUser =
                Boolean(currentUserId) && v.actorId === currentUserId;
              const initial = (v.actorName || "?").slice(0, 1).toUpperCase();

              return (
                <div
                  className={cn(
                    "flex flex-col gap-1 rounded-lg p-2 transition-colors",
                    isShowingChanges
                      ? "bg-(--bg-selected)"
                      : "hover:bg-(--bg-hover)",
                  )}
                  data-slot="office-version-item"
                  data-version={v.versionNumber}
                  key={v.id}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        "grid size-5 shrink-0 place-items-center rounded-full font-semibold text-[10px]",
                        isCurrentUser
                          ? "bg-(--action-primary) text-(--action-on-primary)"
                          : "bg-(--brand-violet) text-(--brand-on-violet)",
                      )}
                    >
                      {initial}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium text-(--text-strong) text-[12.5px]">
                      {t("Version {{version}} · {{actor}}", {
                        version: v.versionNumber,
                        actor: v.actorName,
                      })}
                    </span>
                    <span className="shrink-0 text-(--text-muted) text-[11.5px]">
                      {relativeTime(v.createdAt)}
                    </span>
                  </div>

                  <p className="text-(--text-default) text-xs leading-[17px]">
                    {v.summary}
                  </p>

                  <div className="flex items-center gap-3 pt-0.5">
                    {isShowingChanges ? (
                      <span
                        className="font-medium text-(--border-focus) text-xs"
                        data-slot="office-version-showing-changes"
                      >
                        {t("Showing changes")}
                      </span>
                    ) : (
                      <>
                        <button
                          className="font-medium text-(--border-focus) text-xs hover:underline"
                          data-slot="office-version-see-changes"
                          onClick={() => onShowChanges(v.versionNumber)}
                          type="button"
                        >
                          {t("See changes")}
                        </button>
                        {canEdit && v.versionNumber !== currentVersion ? (
                          <button
                            className="font-medium text-(--text-muted) text-xs hover:text-(--text-strong) hover:underline disabled:opacity-50"
                            data-slot="office-version-restore"
                            disabled={isRestoring}
                            onClick={() => onRestoreVersion(v.versionNumber)}
                            type="button"
                          >
                            {t("Restore this version")}
                          </button>
                        ) : null}
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
