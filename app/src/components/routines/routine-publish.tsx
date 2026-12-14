import { useTranslation } from "react-i18next";
import { MAIN_CONVERSATION, NEW_CONVERSATION } from "@/lib/routines/form";
import { cn } from "@/lib/utils";

/**
 * Where a routine publishes, as two choices rather than a conversation picker: the agent's main
 * conversation (the default the CEO chose on 04/12) or a new conversation every time.
 *
 * THE MAIN CONVERSATION IS THE SERVER'S CALL, not a channel read from the browser: the create route
 * treats an absent `channelId` as the main one and finds-or-creates it in the same request. That is
 * why choosing it sends no id at all. A conversation the screen was opened from (the clock beside a
 * message box) is shown as a third, selected choice, so that flow keeps posting where it was asked.
 */
export function RoutinePublishChoice({
  agentName,
  channelId,
  onValueChange,
  presetChannel,
}: {
  agentName: string;
  channelId: string;
  onValueChange: (value: string) => void;
  /** A conversation the new routine started from (`?channelId=`). */
  presetChannel?: { id: string; title: string | null } | null;
}) {
  const { t } = useTranslation();
  const choices: {
    id: string;
    title: string;
    description: string;
  }[] = [
    {
      id: MAIN_CONVERSATION,
      title: t("Main conversation of {{name}}", { name: agentName }),
      description: t(
        "Default. The result arrives in the conversation you already have with it.",
      ),
    },
    {
      id: NEW_CONVERSATION,
      title: t("A new conversation each time"),
      description: t("Every run opens a conversation of its own."),
    },
  ];
  if (presetChannel && presetChannel.id !== undefined) {
    choices.push({
      id: presetChannel.id,
      title: t("This conversation: {{name}}", {
        name: presetChannel.title ?? t("Untitled conversation"),
      }),
      description: t("The routine posts where you asked for it."),
    });
  }
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5">
      <legend className="mb-1.5 font-medium text-[12px] text-(--text-strong) leading-[15px]">
        {t("Where it publishes")}
      </legend>
      <div className="flex flex-col gap-1.5">
        {choices.map((choice) => {
          const selected = channelId === choice.id;
          return (
            <label
              className={cn(
                "flex w-full cursor-pointer items-start gap-2.5 rounded-[8px] border px-3 py-2.5 text-left transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-(--border-focus)",
                selected
                  ? "border-(--border-focus) bg-(--bg-selected)"
                  : "border-(--border-default) bg-(--bg-canvas) hover:bg-(--bg-hover)",
              )}
              key={choice.id}
            >
              <input
                checked={selected}
                className="sr-only"
                name="routine-publish"
                onChange={() => onValueChange(choice.id)}
                type="radio"
                value={choice.id}
              />
              <span
                aria-hidden="true"
                className={cn(
                  "size-4 shrink-0 rounded-full border-solid bg-(--bg-canvas)",
                  selected
                    ? "border-[5px] border-(--action-primary)"
                    : "border-[1.5px] border-(--border-strong)",
                )}
              />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="font-medium text-[13px] text-(--text-strong) leading-4">
                  {choice.title}
                </span>
                <span className="text-(--text-muted) text-[12px] leading-[15px]">
                  {choice.description}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
