import { IconBolt } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import type { AgentProfile } from "@/lib/agents/queries";

/**
 * The first message of the chat, from the agent that leads: who they are and what they do for the
 * person. It is a screen element, not a message in the thread, so it never enters the history.
 */
export function StartWelcome({ leader }: { leader: AgentProfile }) {
  const { t } = useTranslation();
  return (
    <div className="flex w-full items-start gap-3" data-testid="start-welcome">
      <AbstractAvatar
        imageUrl={leader.avatarImageUrl}
        name={leader.name}
        seed={leader.avatarSeed}
        size={36}
      />
      <div className="min-w-0 flex-1 rounded-2xl rounded-tl-sm bg-muted px-4 py-3 text-sm leading-relaxed">
        <p className="font-semibold text-balance">
          {t("Hi! This is {{name}}. I'll set up your agents with you.", {
            name: leader.name,
          })}
        </p>
        <p className="mt-2 text-muted-foreground">
          {t("Choose what you want help with and your agents show up here.")}
        </p>
      </div>
    </div>
  );
}

/** What the right-hand panel said in the reference: nobody answers until an AI is connected. */
export function NoAiNote() {
  const { t } = useTranslation();
  return (
    <p
      className="mt-2 flex w-full items-center justify-center gap-1.5 text-center text-muted-foreground text-xs"
      data-testid="start-no-ai"
    >
      <IconBolt aria-hidden className="size-3.5 shrink-0" />
      <span>
        {t("Connect an AI so your agents can answer.")}{" "}
        <Link className="underline underline-offset-2" to="/settings/ai">
          {t("AI accounts")}
        </Link>
      </span>
    </p>
  );
}
