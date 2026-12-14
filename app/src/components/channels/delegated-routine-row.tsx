import type { DelegatedRoutinePart } from "@openbot/shared/delegated-routine";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { deleteRoutineMutationOptions } from "@/lib/routines/mutations";
import { routinesQueryOptions } from "@/lib/routines/queries";

export function DelegatedRoutineRow({
  routine,
}: {
  routine: DelegatedRoutinePart;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [undone, setUndone] = useState(false);
  const client = useQueryClient();
  const routines = useQuery(routinesQueryOptions());
  const gone =
    !routines.isFetching &&
    routines.data !== undefined &&
    !routines.data.routines.some((item) => item.id === routine.routineId);
  const undo = useMutation({
    ...deleteRoutineMutationOptions(client),
    onSuccess: () => {
      setUndone(true);
      void client.invalidateQueries({
        queryKey: routinesQueryOptions().queryKey,
      });
    },
  });
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
        <span>
          <Trans
            components={{ strong: <strong /> }}
            i18nKey="{{leader}} created the routine <strong>{{title}}</strong> for {{member}}"
            values={{
              leader: routine.leader,
              title: routine.title,
              member: routine.member,
            }}
          />
        </span>
        {undone || gone ? (
          <span>{t("Routine removed")}</span>
        ) : (
          <>
            <button type="button" onClick={() => setOpen(true)}>
              {t("See what changed")}
            </button>
            <button
              type="button"
              disabled={undo.isPending}
              onClick={() => undo.mutate(routine.routineId)}
            >
              {t("Undo")}
            </button>
          </>
        )}
        {undo.error && <span role="alert">{undo.error.message}</span>}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{routine.title}</DialogTitle>
            <DialogDescription>
              {t("Routine created for {{member}}", { member: routine.member })}
            </DialogDescription>
          </DialogHeader>
          <p>{routine.instruction}</p>
          <p>
            {routine.cron} · {routine.timezone}
          </p>
        </DialogContent>
      </Dialog>
    </>
  );
}
