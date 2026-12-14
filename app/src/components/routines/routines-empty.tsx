import {
  IconChecklist,
  IconCoin,
  IconMail,
  IconPlus,
  IconRepeat,
} from "@tabler/icons-react";
import type { ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { RoutineDraft } from "@/lib/routines/form";

type Example = {
  id: string;
  icon: ComponentType<{ className?: string }>;
  title: string;
  when: string;
  draft: RoutineDraft;
};

/**
 * The empty Routines tab, as the drawing shows it: the repeat mark, a sentence about what a routine
 * is, the one primary action, and three examples. Each example opens the New routine column already
 * filled, so the first routine is a choice rather than a blank form.
 */
export function RoutinesEmpty({
  onNew,
}: {
  onNew: (draft: RoutineDraft) => void;
}) {
  const { t } = useTranslation();
  const examples: Example[] = [
    {
      id: "inbox",
      icon: IconMail,
      title: t("Inbox summary"),
      when: t("Every weekday at {{time}}", { time: "08:00" }),
      draft: {
        instruction: t(
          "Every weekday morning, read my unread email and send me a short summary of what needs an answer today.",
        ),
        title: t("Inbox summary"),
        repeat: "weekdays",
        time: "08:00",
      },
    },
    {
      id: "sales",
      icon: IconCoin,
      title: t("Weekly sales report"),
      when: t("Every {{day}} at {{time}}", {
        day: t("Monday"),
        time: "09:00",
      }),
      draft: {
        instruction: t(
          "Every Monday morning, put together last week's sales and compare them with the week before.",
        ),
        title: t("Weekly sales report"),
        repeat: "weekly",
        weekday: "1",
        time: "09:00",
      },
    },
    {
      id: "overdue",
      icon: IconChecklist,
      title: t("Review overdue tasks"),
      when: t("Every day at {{time}}", { time: "17:00" }),
      draft: {
        instruction: t(
          "Every day at the end of the afternoon, list the tasks that are overdue and tell me which ones need me first.",
        ),
        title: t("Review overdue tasks"),
        repeat: "daily",
        time: "17:00",
      },
    },
  ];
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3.5 pb-20">
      <span className="grid size-12 place-items-center rounded-full bg-muted">
        <IconRepeat
          aria-hidden="true"
          className="size-5 text-muted-foreground"
        />
      </span>
      <div className="flex max-w-md flex-col items-center gap-1 text-center">
        <h2 className="font-semibold text-base text-foreground">
          {t("No routines yet")}
        </h2>
        <p className="text-[13px] text-muted-foreground">
          {t("Set a task and a time, and the agent does it on its own.")}
        </p>
      </div>
      <Button onClick={() => onNew({})} size="sm" type="button">
        <IconPlus />
        {t("New routine")}
      </Button>
      <div className="flex flex-wrap items-stretch justify-center gap-3 pt-4">
        {examples.map((example) => (
          <button
            className="flex w-[232px] max-w-full flex-col items-start gap-2 rounded-xl border border-border bg-card p-3.5 text-left outline-none transition-colors hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-ring"
            key={example.id}
            onClick={() => onNew(example.draft)}
            type="button"
          >
            <span className="grid size-7 place-items-center rounded-md bg-muted">
              <example.icon className="size-4 text-muted-foreground" />
            </span>
            <span className="font-medium text-[13px] text-foreground">
              {example.title}
            </span>
            <span className="text-muted-foreground text-xs">
              {example.when}
            </span>
          </button>
        ))}
      </div>
      <p className="text-muted-foreground text-xs">
        {t("One click on an example opens New routine already filled.")}
      </p>
    </div>
  );
}
