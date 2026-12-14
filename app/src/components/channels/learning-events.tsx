import { IconBrain, IconChevronRight, IconSparkles } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useManagePaths } from "@/lib/manage-paths";
import {
  type LearningEvent,
  memoryPrevious,
  memoryText,
  skillName,
} from "@/lib/learning/events";

/**
 * What the turn taught the Bot, at the end of the turn that taught it.
 *
 * A skill is one quiet centred line, because it is a fact about the Bot and not a message from it;
 * the name is the way into the skill. The memories are a disclosure, because a turn that rewrote
 * five entries would otherwise push the answer off the screen. Each memory keeps the server's
 * `[removido]` where a credential was, and an update shows the old text struck through above the
 * new one, so the change is readable without opening the profile.
 */
export function LearningEvents({
  events,
}: {
  events: readonly LearningEvent[];
}) {
  const { t, i18n } = useTranslation();
  const paths = useManagePaths();
  const skills = events.filter((event) => event.type === "skill.created");
  const memories = events.filter(
    (event) => event.type === "memory.saved" || event.type === "memory.updated",
  );
  if (skills.length === 0 && memories.length === 0) return null;

  const time = (event: LearningEvent) =>
    new Intl.DateTimeFormat(i18n.language, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(event.createdAt));

  const saved = memories.filter(
    (event) => event.type === "memory.saved",
  ).length;
  const updated = memories.length - saved;
  const parts = [
    saved > 0 ? t("{{count}} saved", { count: saved }) : null,
    updated > 0 ? t("{{count}} updated", { count: updated }) : null,
  ].filter((part): part is string => part !== null);
  const summary = t("Memories: {{changes}}", {
    changes: parts.join(` ${t("and")} `),
  });

  return (
    <div
      className="my-2 flex flex-col items-center gap-2"
      data-learning-events=""
    >
      {skills.map((event) => {
        const name = skillName(event);
        if (!name) return null;
        return (
          <p
            className="flex flex-wrap items-center justify-center gap-1.5 text-muted-foreground text-xs"
            key={event.eventId}
          >
            <IconSparkles aria-hidden="true" className="size-3.5" />
            {t("Skill created")}
            <span aria-hidden="true">·</span>
            <Link
              aria-label={t("Open skill {{name}}", { name })}
              className="font-medium text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground"
              {...paths.skill(name)}
            >
              {name}
            </Link>
            <span aria-hidden="true">·</span>
            <time dateTime={event.createdAt}>{time(event)}</time>
          </p>
        );
      })}
      {memories.length > 0 ? (
        <details className="group w-full max-w-lg rounded-xl border border-border/70 bg-muted/20 px-3 py-2 text-xs">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <IconBrain aria-hidden="true" className="size-3.5" />
            <span>{summary}</span>
            <IconChevronRight
              aria-hidden="true"
              className="ml-auto size-3.5 transition-transform group-open:rotate-90"
            />
          </summary>
          <ul className="mt-2 flex flex-col gap-2.5">
            {memories.map((event) => {
              const text = memoryText(event);
              const previous = memoryPrevious(event);
              return (
                <li
                  className="border-border/60 border-t pt-2.5 first:border-0 first:pt-0"
                  key={event.eventId}
                >
                  <span className="mb-1 inline-flex rounded-full bg-muted px-1.5 py-0.5 font-medium text-[0.65rem] text-muted-foreground">
                    {event.type === "memory.saved"
                      ? t("Saved", { context: "memory" })
                      : t("Updated", { context: "memory" })}
                  </span>
                  {previous ? (
                    <s className="block whitespace-pre-wrap break-words text-muted-foreground/70">
                      {previous}
                    </s>
                  ) : null}
                  {text ? (
                    <p className="whitespace-pre-wrap break-words text-foreground">
                      {text}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
