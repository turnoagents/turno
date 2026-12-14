import { useForm } from "@tanstack/react-form";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { channelListQueryOptions } from "@/lib/channels/queries";
import {
  anchorFrom,
  browserTimeZone,
  cronFrom,
  MAIN_CONVERSATION,
  NEW_CONVERSATION,
  type RoutineDraft,
  type RoutineFormValues,
  routineFormSchema,
  todayAsDate,
} from "@/lib/routines/form";
import { createRoutineMutationOptions } from "@/lib/routines/mutations";
import { queryClient } from "@/query-client";

/**
 * The state behind a routine form: the agents and conversations it reads, the create call, and the
 * fields themselves. Shared by the column (the way routines are made now) and the page the
 * conversation panel still draws, so the two cannot disagree about a default or a validation.
 *
 * `draft` is an example from the empty state or a routine being duplicated; `agentId` and
 * `channelId` arrive from a Bot or a conversation. Publishing defaults to the agent's MAIN
 * conversation, which the server resolves from an absent `channelId`; nothing is created from the
 * browser just by opening the form.
 */
export function useRoutineForm({
  agentId,
  channelId,
  draft,
  onDone,
}: {
  agentId?: string;
  channelId?: string;
  draft?: RoutineDraft;
  onDone?: () => void;
}) {
  const agents = useQuery(agentListQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());
  const createRoutine = useMutation(createRoutineMutationOptions(queryClient));
  const timeZone = browserTimeZone();

  const defaultValues: RoutineFormValues = {
    agentId: draft?.agentId ?? agentId ?? "",
    instruction: draft?.instruction ?? "",
    title: draft?.title ?? "",
    repeat: draft?.repeat ?? "weekdays",
    time: draft?.time ?? "09:00",
    weekday: draft?.weekday ?? "1",
    monthDay: "1",
    everyNWeeks: "2",
    startDate: draft?.startDate ?? todayAsDate(),
    channelId:
      draft?.channelId ??
      (channelId && agentId ? channelId : MAIN_CONVERSATION),
  };

  const form = useForm({
    defaultValues,
    validators: { onSubmit: routineFormSchema },
    onSubmit: async ({ value }) => {
      await createRoutine.mutateAsync({
        agentId: value.agentId,
        instruction: value.instruction.trim(),
        ...(value.title.trim() ? { title: value.title.trim() } : {}),
        cron: cronFrom(value),
        timezone: timeZone,
        ...(value.repeat === "weeks"
          ? {
              everyNWeeks: Number(value.everyNWeeks),
              anchorAt: anchorFrom(value.startDate),
            }
          : {}),
        // The main conversation is the server's own fallback: send no id, make nothing here.
        ...(value.channelId === MAIN_CONVERSATION
          ? {}
          : { channelId: value.channelId }),
      });
      onDone?.();
    },
  });

  /* A form opened before the roster arrived still starts on somebody: the first agent it can use. */
  const firstAgentId = agents.data?.[0]?.id;
  useEffect(() => {
    if (!firstAgentId) return;
    if (form.getFieldValue("agentId")) return;
    form.setFieldValue("agentId", firstAgentId);
  }, [firstAgentId, form]);

  return {
    agents: agents.data ?? [],
    agentsPending: agents.isPending,
    channels: channels.data ?? [],
    createRoutine,
    form,
    timeZone,
  };
}

export type RoutineFormApi = ReturnType<typeof useRoutineForm>["form"];

/** The two sentinels have no conversation title: the choice itself says what they are. */
export function presetChannelOf(
  channels: { id: string; summary: string | null; name: string | null }[],
  channelId: string | undefined,
): { id: string; title: string | null } | null {
  if (
    !channelId ||
    channelId === MAIN_CONVERSATION ||
    channelId === NEW_CONVERSATION
  )
    return null;
  const channel = channels.find((candidate) => candidate.id === channelId);
  if (!channel) return { id: channelId, title: null };
  return { id: channel.id, title: channel.summary ?? channel.name };
}
