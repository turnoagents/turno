/** When a page refreshes itself. The three choices people ask for, in words and never in cron. */
import type { PageDetail } from "@openbot/shared/pages";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { pageKeys, schedulePageRefresh } from "@/lib/pages";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

const CHOICES = [
  { label: "Every day (9:00)", cron: "0 9 * * *" },
  { label: "Every Monday (9:00)", cron: "0 9 * * 1" },
  { label: "Every hour", cron: "0 * * * *" },
] as const;

export function PageScheduleDialog({
  page,
  agentId,
  open,
  onOpenChange,
}: {
  page: PageDetail;
  agentId?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const now = page.refresh?.cron;
  const [cron, setCron] = useState<string>(now ?? CHOICES[0].cron);
  useEffect(() => {
    if (open) setCron(now ?? CHOICES[0].cron);
  }, [open, now]);
  const save = useMutation({
    mutationFn: () =>
      schedulePageRefresh(page.id, {
        cron,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(agentId ? { agentId } : {}),
      }),
    onSuccess: () => {
      onOpenChange(false);
      void queryClient.invalidateQueries({
        queryKey: pageKeys.detail(page.id),
      });
      toast.add({ title: t("Scheduled refresh saved.") });
    },
    onError: (error) =>
      toast.add({
        title:
          error instanceof Error
            ? error.message
            : t("Couldn't schedule page refresh."),
        type: "error",
      }),
  });
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle>{t("Update on a schedule")}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <div
            aria-label={t("Refresh frequency")}
            className="flex flex-wrap gap-2"
            role="radiogroup"
          >
            {CHOICES.map((choice) => (
              // biome-ignore lint/a11y/useSemanticElements: the app's chips are buttons with a radio role.
              <button
                aria-checked={cron === choice.cron}
                className={cn(
                  "h-8 rounded-lg border px-3 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-(--border-focus)",
                  cron === choice.cron
                    ? "border-(--border-focus) bg-(--bg-selected) text-(--text-strong)"
                    : "border-(--border-default) hover:bg-(--app-hover)",
                )}
                key={choice.cron}
                onClick={() => setCron(choice.cron)}
                role="radio"
                type="button"
              >
                {t(choice.label)}
              </button>
            ))}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("Cancel")}
          </Button>
          <Button
            disabled={save.isPending}
            onClick={() => save.mutate()}
            type="button"
          >
            {save.isPending ? t("Saving…") : t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
