import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  AgentHandoffMarker,
  handoffVerb,
} from "@/components/channels/agent-handoff-marker";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { channelQueryOptions } from "@/lib/channels/queries";
import { useActiveBotId } from "@/lib/copilot/active-bot";
import { HANDED_OVER, INTERRUPTED } from "@/lib/copilot/markers";
import { asText, saidItWentAhead } from "@/lib/plugins/tool-result";
import { useRenderTool, useTurnoChatConfiguration } from "@/lib/turno-chat";
import { cn } from "@/lib/utils";

/**
 * How a Bot handing work to another Bot reads in the transcript.
 *
 * RENDER ONLY. `message_bot` runs on the server, where the grant, the caps and the audit row are, so
 * nothing here registers a tool or decides anything. What it registers is a marker, because a hop
 * that happens off-screen is the thing the issue asks to avoid: a conversation that quietly fans
 * out to four Bots and bills for all of them should say so while it is doing it.
 *
 * The marker is the same one the answer arrives under (see `AgentHandoffMarker`): a small centred
 * line that says which way the message went, which Bot it was about, and the hour; the arrow opens
 * the request itself. That keeps the transcript's edge for the two people in the conversation and
 * gives the side conversation its own quiet place.
 */
const parameters = z.object({
  bot: z.string().optional(),
  task: z.string().optional(),
  constraints: z.string().optional(),
  expecting: z.string().optional(),
});

/**
 * Whether the deployment refused the hop.
 *
 * The result is a sentence the Bot can say either way, because a refusal mid-run is an answer rather
 * than an exception. The transcript still has to tell the two apart: one is a Bot bringing in help,
 * the other is a boundary holding, and drawing them the same way would make a working cap look like
 * a working handoff.
 */
function refused(result: unknown): boolean {
  return !saidItWentAhead(result, HANDED_OVER);
}

/**
 * The conversation a path names, or nothing when it names none.
 *
 * `/channel/new` is a page, not a channel: its last segment is the word "new", and reading it as an
 * id asked the server for `GET /api/channels/new` on every direct visit to a new conversation
 * (#377, D04). Only a segment that is not the route's own name is an id.
 */
export function agentProfilePath(pathname: string): string | undefined {
  const segment = /^\/channel\/([^/?#]+)/.exec(pathname)?.[1];
  if (!segment || segment === "new") return undefined;
  return segment;
}

export function HandoffTool() {
  const { t } = useTranslation();
  const chat = useTurnoChatConfiguration();
  const activeBot = useActiveBotId();
  const agents = useQuery(agentListQueryOptions()).data;
  // The channel knows whose conversation this is; the active-Bot context is the placeholder on
  // some surfaces, so the path is the fallback that names the asking Bot.
  const channelId =
    typeof window === "undefined"
      ? undefined
      : agentProfilePath(window.location.pathname);
  const channel = useQuery({
    ...channelQueryOptions(channelId ?? ""),
    enabled: Boolean(channelId),
  }).data;
  const fromId = channel?.agentIds?.[0] ?? activeBot;
  const fromName = agents?.find((agent) => agent.id === fromId)?.name;
  const timelineId = channel?.threadId ?? chat?.threadId;

  useRenderTool(
    {
      name: "message_bot",
      parameters,
      render: ({ parameters: given, result, status, toolCallId }) => {
        const asked = given?.bot?.trim();
        const running = status !== "complete" && result === undefined;
        const answer = typeof result === "string" ? asText(result) : result;
        const fromResult =
          typeof answer === "string"
            ? /\bFrom ([^.]+)\./.exec(answer)?.[1]
            : undefined;
        const target = asked
          ? agents?.find((agent) => agent.name === asked)
          : undefined;
        const targetName = target?.name ?? asked;
        const blocked = !running && refused(result);
        const verb = handoffVerb(given?.expecting);
        /*
         * THE SAMPLE'S TWO PHRASINGS, each naming the Bot the verb points at. "Mensagem de" names
         * who sent it; "Informou" names who was told. Both are the sample's, and neither invents a
         * second name on a line meant to stay quiet.
         */
        const subject =
          verb === "informed"
            ? (targetName ?? fromName ?? fromResult ?? t("This agent"))
            : (fromName ?? fromResult ?? t("This agent"));
        const subjectId = verb === "informed" ? target?.id : fromId;
        return (
          <AgentHandoffMarker
            botId={subjectId}
            name={subject}
            refused={blocked}
            running={running}
            timeId={toolCallId}
            timelineId={timelineId}
            verb={verb}
          >
            {/*
             * The parts, kept as parts. The asking model was made to name them so the receiving one
             * need not infer them, and a person reading the conversation gets the same benefit: who
             * it went to, what was asked, what bounded it, and what was wanted back.
             */}
            <div className="space-y-1.5">
              {targetName ? (
                <p className="break-words text-muted-foreground">
                  {t("To {{name}}", { name: targetName })}
                </p>
              ) : null}
              {given?.task ? (
                <p className="whitespace-pre-wrap break-words text-foreground/85">
                  {given.task}
                </p>
              ) : null}
              {given?.constraints ? (
                <p className="whitespace-pre-wrap break-words text-muted-foreground">
                  {t("Constraints: {{text}}", { text: given.constraints })}
                </p>
              ) : null}
              {given?.expecting?.trim() ? (
                <p className="whitespace-pre-wrap break-words text-muted-foreground">
                  {t("Wanted back: {{text}}", { text: given.expecting })}
                </p>
              ) : null}
              {blocked && typeof answer === "string" ? (
                <p className="whitespace-pre-wrap break-words text-destructive">
                  {answer}
                </p>
              ) : null}
            </div>
          </AgentHandoffMarker>
        );
      },
    },
    [agents, fromId, fromName, t, timelineId],
  );

  useRenderTool(
    {
      name: "interrupt_agent",
      parameters: z.object({ bot: z.string().optional() }),
      render: ({ parameters: given, result, status, toolCallId }) => {
        const running = status !== "complete" && result === undefined;
        const answer = typeof result === "string" ? asText(result) : result;
        const stopped =
          typeof answer === "string" && answer.startsWith(INTERRUPTED);
        const asked = given?.bot?.trim();
        const target = asked
          ? agents?.find((agent) => agent.name === asked)
          : undefined;
        const targetName = target?.name ?? asked;
        return (
          <AgentHandoffMarker
            botId={target?.id}
            name={targetName ?? t("another agent")}
            refused={!running && !stopped}
            running={running}
            timeId={toolCallId}
            timelineId={timelineId}
            verb="interrupted"
          >
            <p
              className={cn(
                "whitespace-pre-wrap break-words",
                !running && !stopped
                  ? "text-destructive"
                  : "text-muted-foreground",
              )}
            >
              {running
                ? t("Interrupting the task…")
                : stopped
                  ? t("The task for {{name}} was interrupted.", {
                      name: targetName ?? t("another agent"),
                    })
                  : typeof answer === "string"
                    ? answer
                    : ""}
            </p>
          </AgentHandoffMarker>
        );
      },
    },
    [agents, t, timelineId],
  );

  return null;
}
