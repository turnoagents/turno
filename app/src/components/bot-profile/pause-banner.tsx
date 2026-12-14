import { IconPlayerPause } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import i18n from "@/i18n";
import { setBotPausedMutationOptions } from "@/lib/bot-lifecycle/mutations";
import { botLifecycleQueryOptions } from "@/lib/bot-lifecycle/queries";
import { queryClient } from "@/query-client";

/**
 * "Paused, tap to resume", wherever a paused Bot is shown.
 *
 * Renders nothing while the Bot runs, or while its state is loading, so a surface can drop it in
 * above a conversation or a profile without deciding anything itself.
 */
export function BotPausedBanner({ agentId }: { agentId: string }) {
  const lifecycle = useQuery(botLifecycleQueryOptions(agentId));
  const resume = useMutation(setBotPausedMutationOptions(queryClient));
  if (!lifecycle.data?.paused) return null;
  return (
    <Button
      /*
       * THIS IS THE ONLY PLACE THE PAUSE IS SAID (#377, D19c). The conversation's own note is the
       * quiet "Not sent: agent paused" under the message that did not go; the state and the action
       * live here, once. With one Resume on screen the visible label is also the accessible name.
       */
      className="w-full justify-center gap-2"
      disabled={resume.isPending}
      onClick={() => resume.mutate({ agentId, paused: false })}
      variant="secondary"
    >
      <IconPlayerPause />
      {resume.isPending ? i18n.t("Resuming…") : i18n.t("Agent paused. Resume?")}
    </Button>
  );
}
