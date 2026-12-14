import {
  IconCopy,
  IconDots,
  IconMessageCircle,
  IconPencil,
  IconPlayerPause,
  IconPlayerPlay,
  IconTrash,
} from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { routineName } from "@/lib/routines/list";
import type { RoutineRecord } from "@/lib/routines/queries";

/**
 * The "…" of a routine: Rodar agora, Pausar, Editar, Duplicar, Abrir conversa and Excluir.
 *
 * Delete does not ask. It takes the routine off the screen at once and the screen keeps a way back
 * for a few seconds; the panel and the list both offer the same menu.
 *
 * Edit opens the same column with the words and the destination in fields; the agent and the
 * schedule are not part of that write.
 */
export function RoutineMenu({
  canDuplicate = true,
  onDelete,
  onDuplicate,
  onEdit,
  onOpenConversation,
  onRunNow,
  onToggleEnabled,
  pending,
  routine,
}: {
  /** The form can rebuild this schedule; a shape it cannot read is not silently changed. */
  canDuplicate?: boolean;
  onDelete: () => void;
  onDuplicate: () => void;
  onEdit: () => void;
  onOpenConversation: () => void;
  onRunNow: () => void;
  onToggleEnabled: () => void;
  /** A write already on its way for this routine. */
  pending?: boolean;
  routine: RoutineRecord;
}) {
  const { t } = useTranslation();
  const name = routineName(routine);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            aria-label={t("More options for {{name}}", { name })}
            className="inline-flex size-7 items-center justify-center rounded-md text-(--text-muted) outline-none transition-colors hover:bg-(--bg-selected) hover:text-(--text-brand) focus-visible:ring-2 focus-visible:ring-(--border-focus)"
            type="button"
          >
            <IconDots aria-hidden="true" className="size-4" stroke={1.75} />
          </button>
        }
      />
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem
          disabled={!routine.enabled || pending}
          onClick={onRunNow}
        >
          <IconPlayerPlay />
          {t("Run now")}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={pending} onClick={onToggleEnabled}>
          {routine.enabled ? <IconPlayerPause /> : <IconPlayerPlay />}
          {routine.enabled ? t("Pause") : t("Resume")}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={pending} onClick={onEdit}>
          <IconPencil />
          {t("Edit")}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!canDuplicate}
          onClick={onDuplicate}
          title={
            canDuplicate
              ? undefined
              : t("This schedule can't be rebuilt in New routine.")
          }
        >
          <IconCopy />
          {t("Duplicate")}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={routine.channel.gone}
          onClick={onOpenConversation}
        >
          <IconMessageCircle />
          {t("Open conversation")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onDelete} variant="destructive">
          <IconTrash />
          {t("Delete")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
