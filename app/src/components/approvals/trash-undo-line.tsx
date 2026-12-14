import { IconCircleCheck, IconTrash } from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  type ApprovalUndoView,
  undoApprovedActionMutationOptions,
} from "@/lib/approvals";
import { queryClient } from "@/query-client";

/**
 * The quiet line after Auto mode deletes a file in a granted folder (#625): it went to the Trash,
 * and one press puts it back.
 *
 * The server only lists an undo when the action was allowed without a card and the desktop moved
 * everything to the Trash, so this line never promises a restore the disk cannot do. Once restored
 * the same pill says so and offers nothing more; a failure keeps Undo and says why.
 */
export function TrashUndoLine({ view }: { view: ApprovalUndoView }) {
  const { t } = useTranslation();
  const restore = useMutation(undoApprovedActionMutationOptions(queryClient));
  const restored = restore.isSuccess || view.state === "restored";
  const gone = view.state === "gone" && !restore.isSuccess;

  if (restored)
    return (
      <p
        className="my-2 inline-flex max-w-full items-center gap-2.5 rounded-full border border-(--border-default) bg-(--bg-surface) px-3 py-1.5 text-[13px] text-(--text-muted) leading-[19.5px]"
        data-slot="trash-undo"
        role="status"
      >
        <IconCircleCheck
          aria-hidden="true"
          className="size-3.5 shrink-0 text-(--status-online)"
          stroke={1.75}
        />
        <span className="truncate">{t("Restored")}</span>
      </p>
    );

  return (
    <div className="my-2 flex max-w-full flex-col gap-1" data-slot="trash-undo">
      <div className="inline-flex max-w-full items-center gap-2.5 self-start rounded-full border border-(--border-default) bg-(--bg-surface) py-1.5 pr-2 pl-3 text-[13px] leading-[19.5px]">
        <IconTrash
          aria-hidden="true"
          className="size-3.5 shrink-0 text-(--text-muted)"
          stroke={1.5}
        />
        <span className="min-w-0 truncate text-(--text-muted)">
          {t("Deleted {{name}}", { name: view.allowedWithUndo.label })}
          <span className="max-sm:hidden"> · {t("went to the Trash")}</span>
        </span>
        {gone ? null : (
          <button
            className="shrink-0 rounded-sm px-1 font-medium text-(--text-strong) outline-none transition-colors hover:text-(--text-brand) focus-visible:ring-2 focus-visible:ring-(--border-focus) disabled:opacity-60"
            disabled={restore.isPending}
            onClick={() => restore.mutate(view.allowedWithUndo.undoId)}
            type="button"
          >
            {restore.isPending ? t("Undoing…") : t("Undo")}
          </button>
        )}
      </div>
      {gone ? (
        <p className="text-(--text-muted) text-xs">
          {t("That file is no longer in the Trash, so it can't be put back.")}
        </p>
      ) : null}
      {restore.error ? (
        <p className="text-(--text-danger) text-xs" role="alert">
          {restore.error.message}
        </p>
      ) : null}
    </div>
  );
}
