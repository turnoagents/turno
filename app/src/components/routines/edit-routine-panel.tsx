import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { AgentProfile } from "@/lib/agents/queries";
import { mainChannelQueryOptions } from "@/lib/channels/queries";
import {
  MAIN_CONVERSATION,
  NEW_CONVERSATION,
  scheduleText,
} from "@/lib/routines/form";
import { agentNameOf, routineName } from "@/lib/routines/list";
import { updateRoutineMutationOptions } from "@/lib/routines/mutations";
import type { RoutineRecord } from "@/lib/routines/queries";
import { RoutinePublishChoice } from "./routine-publish";
import { ScheduleEditor } from "./routine-row";

/**
 * Edit a routine in its column: what it does, what it is called and where it publishes, in one
 * `PUT /api/routines/:id` (Vértice, #695). The agent and the schedule are not part of this write —
 * the agent is fixed and the schedule has its own control on the overview — so they are shown as
 * facts, not fields.
 *
 * THE MAIN CONVERSATION NEEDS ITS ID HERE. Create may omit `channelId` and let the server fall back
 * to the main; update cannot, so choosing Main resolves `GET /api/channels/:agentId/main` first and
 * sends that id. A choice that did not change sends nothing, so a save of the words alone never
 * touches where the routine publishes.
 */
export function EditRoutinePanelContent({
  agent,
  mainChannelId,
  onCancel,
  onDone,
  routine,
}: {
  agent: AgentProfile | undefined;
  /** The conversation the agent already lives in, when the roster holds it. */
  mainChannelId?: string;
  onCancel: () => void;
  onDone: () => void;
  routine: RoutineRecord;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const update = useMutation(updateRoutineMutationOptions(queryClient));
  /*
   * THE DESTINATION IS THE SERVER'S DATA, NOT THE TITLE (#697 r2). The main conversation of a Bot
   * that has not spoken yet is titled "New conversation", which used to be read as "a new
   * conversation each time". The stored flag decides; the main conversation is still recognized by
   * its id.
   */
  const initialChoice = routine.channel.gone
    ? MAIN_CONVERSATION
    : routine.dedicatedChannel
      ? NEW_CONVERSATION
      : mainChannelId !== undefined && routine.channel.id === mainChannelId
        ? MAIN_CONVERSATION
        : routine.channel.id;
  const [instruction, setInstruction] = useState(routine.instruction);
  const [title, setTitle] = useState(routine.title ?? "");
  const [channelId, setChannelId] = useState(initialChoice);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /* A double click or a double ⌘↵ is one PUT, not two (#697 r2). */
  const lastSave = useRef(0);

  const save = async () => {
    const now = Date.now();
    if (now - lastSave.current < 800) return;
    lastSave.current = now;
    if (!instruction.trim()) {
      setError(t("Say what the agent should do."));
      return;
    }
    setError(null);
    setSaving(true);
    try {
      let nextChannel: string | undefined;
      if (routine.channel.gone) {
        // The old room is gone, so the save has to name a destination.
        nextChannel =
          channelId === MAIN_CONVERSATION
            ? (
                await queryClient.fetchQuery(
                  mainChannelQueryOptions(routine.agentId),
                )
              ).id
            : channelId;
      } else if (channelId !== initialChoice) {
        nextChannel =
          channelId === MAIN_CONVERSATION
            ? (
                await queryClient.fetchQuery(
                  mainChannelQueryOptions(routine.agentId),
                )
              ).id
            : channelId;
      }
      await update.mutateAsync({
        id: routine.id,
        instruction: instruction.trim(),
        title: title.trim() ? title.trim() : null,
        ...(nextChannel ? { channelId: nextChannel } : {}),
      });
      onDone();
    } catch (thrown) {
      setError(
        thrown instanceof Error
          ? thrown.message
          : t("That routine could not be saved."),
      );
    } finally {
      setSaving(false);
    }
  };

  const currentChannel =
    routine.channel.gone ||
    routine.dedicatedChannel ||
    routine.channel.id === mainChannelId
      ? null
      : {
          id: routine.channel.id,
          title:
            routine.channel.title === "New conversation"
              ? null
              : routine.channel.title,
        };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      onKeyDown={(event) => {
        if (!(event.metaKey || event.ctrlKey) || event.key !== "Enter") return;
        event.preventDefault();
        void save();
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div className="mb-4 flex items-center gap-2 rounded-md bg-(--bg-sunken) px-3 py-2.5 text-[12px] text-(--text-muted)">
          {agent ? (
            <AgentFace
              imageUrl={agent.avatarImageUrl}
              name={agent.name}
              seed={agent.avatarSeed}
              size={20}
            />
          ) : null}
          <span className="min-w-0 truncate">
            {agentNameOf(agent)} · {scheduleText(routine.schedule)}
          </span>
        </div>

        <div className="flex flex-col gap-5">
          <Field>
            <FieldLabel htmlFor="edit-instruction">
              {t("What to do")}
            </FieldLabel>
            <Textarea
              className="min-h-32"
              id="edit-instruction"
              onChange={(event) => setInstruction(event.target.value)}
              rows={5}
              value={instruction}
            />
            <FieldDescription>
              {t(
                "Write it as you would ask a colleague. The agent follows these instructions every time.",
              )}
            </FieldDescription>
          </Field>

          <Field>
            <FieldLabel htmlFor="edit-title">{t("Name")}</FieldLabel>
            <Input
              id="edit-title"
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t("Morning leads")}
              value={title}
            />
            <FieldDescription>
              {t("Optional. The Routines page shows it by this name.")}
            </FieldDescription>
          </Field>

          <RoutinePublishChoice
            agentName={agentNameOf(agent)}
            channelId={channelId}
            onValueChange={setChannelId}
            presetChannel={currentChannel}
          />

          {/* The schedule has its own write and saves as it changes; the words below save on the button. */}
          <ScheduleEditor routine={routine} />

          {routine.channel.gone ? (
            <p className="text-destructive text-xs" role="alert">
              {t(
                "Its conversation was deleted. Choose where it publishes before saving.",
              )}
            </p>
          ) : null}
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex h-[60px] shrink-0 items-center justify-end gap-2 border-t px-4">
        <Button
          disabled={saving}
          onClick={onCancel}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("Cancel")}
        </Button>
        <Button disabled={saving || update.isPending} size="sm" type="submit">
          {saving || update.isPending ? t("Saving…") : t("Save")}
        </Button>
      </div>
    </form>
  );
}

/** A name for the column's header when it edits rather than reads. */
export function editTitle(routine: RoutineRecord): string {
  return routineName(routine);
}
