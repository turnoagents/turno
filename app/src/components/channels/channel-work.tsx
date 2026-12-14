import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import type { ChannelWork } from "@/lib/channels/queries";
import { isTurnWork } from "@/lib/copilot/carried-turn";
import { ProgressRow } from "./progress-row";

/** A Bot as this person knows it: its name, the seed its avatar is drawn from, and its picture. */
export type KnownBot = {
  name: string;
  avatarSeed: string;
  avatarImageUrl?: string | null;
};

/**
 * What a conversation is waiting on, one row each, at the end of the transcript.
 *
 * Driven by the server's list rather than this tab's run, because the work is not this tab's: a Bot
 * the conversation's Bot asked answers out of sight, and a routine fires with nobody's browser
 * open. Without these the conversation looks finished while something is still working on it.
 *
 * Gone when the list empties, which is when the answer is being written into the conversation or
 * the work is over. The caller hides it while its own run is going, so a turn that has just asked
 * another Bot does not show "Asking Ana…" under its own half-written reply.
 */
export function ChannelWorkRows({
  work,
  botOf,
}: {
  work: readonly ChannelWork[] | undefined;
  /** The Bot this person knows by that id, when they know it at all. */
  botOf?: (botId: string) => KnownBot | undefined;
}) {
  const { t } = useTranslation();
  // The person's own turn, carried on by the server, is drawn by the conversation as its own work.
  // Ported from CopilotKit/OpenBot, #2287 (MIT).
  const shown = work?.filter((entry) => !isTurnWork(entry));
  if (!shown || shown.length === 0) return null;
  return (
    <div className="flex flex-col gap-1" data-testid="channel-work">
      {shown.map((entry) => {
        const known = botOf?.(entry.botId);
        const name = known?.name ?? entry.botName;
        return (
          <ProgressRow
            key={entry.key}
            label={labelFor(t, entry, name)}
            // Seeded by the id when the person does not know the Bot, so the same Bot still draws
            // the same face every time.
            media={
              <AbstractAvatar
                imageUrl={known?.avatarImageUrl}
                name={name ?? "Agent"}
                seed={known?.avatarSeed ?? entry.botId}
                size={20}
              />
            }
          />
        );
      })}
    </div>
  );
}

function labelFor(t: TFunction, entry: ChannelWork, name: string | null) {
  if (entry.kind === "handoff") {
    /*
     * A HOP THAT GAVE UP IS NOT STILL ASKING (#473 review v2). This row sat right above the band
     * that said "Não respondeu" and went on saying "Perguntando a Ajudante…", so the transcript
     * contradicted the answer the person had just been given. The queue's own state decides the
     * sentence; there is no guess here either.
     */
    if (entry.state === "failed")
      return name ? t("{{name}} didn't answer", { name }) : t("Didn't answer");
    return name ? t("Asking {{name}}…", { name }) : t("Asking another agent…");
  }
  return name
    ? t("{{name}} is running a routine…", { name })
    : t("A routine is running…");
}
