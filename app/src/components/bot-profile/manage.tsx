import {
  IconChevronRight,
  IconCopy,
  IconEyeOff,
  IconPin,
  IconRefresh,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import i18n from "@/i18n";
import {
  deleteAgentMutationOptions,
  duplicateAgentMutationOptions,
  setAgentHiddenMutationOptions,
  setAgentPinnedMutationOptions,
} from "@/lib/agents/mutations";
import type { AgentProfile } from "@/lib/agents/queries";
import { resetBotMutationOptions } from "@/lib/bot-lifecycle/mutations";
import {
  botResetPlanQueryOptions,
  type ResetPlan,
} from "@/lib/bot-lifecycle/queries";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersMemory,
} from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";

/**
 * Whether this is the personal edition, where one person uses OpenBot. Nobody else has a Bots list
 * or a conversation with a Bot there, so the rows below say nothing about other people.
 */
function usePersonal(): boolean {
  return (
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal"
  );
}

/** Each count the notice lists, in the words the person reads, skipping the kinds with nothing. */
function resetLines(plan: ResetPlan): string[] {
  const lines: [number, string, string][] = [
    [plan.conversations, "conversation", "conversations"],
    [plan.memorySources, "memory source", "memory sources"],
    [plan.memories, "imported memory", "imported memories"],
    [plan.routines, "routine", "routines"],
    [plan.responsibilities, "goal", "goals"],
    [plan.followUps, "scheduled follow-up", "scheduled follow-ups"],
    [plan.formedMemories, "memory it formed", "memories it formed"],
    [plan.backgroundResearch, "background research", "background research"],
    [plan.standingApprovals, "standing permission", "standing permissions"],
  ];
  return lines
    .filter(([count]) => count > 0)
    .map(
      ([count, one, many]) => `${count} ${i18n.t(count === 1 ? one : many)}`,
    );
}

function ResetDialog({
  agent,
  onOpenChange,
  open,
}: {
  agent: AgentProfile;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const plan = useQuery({
    ...botResetPlanQueryOptions(agent.id),
    enabled: open,
  });
  const reset = useMutation(resetBotMutationOptions(queryClient));
  const memory = useOffersMemory();
  const personal = usePersonal();
  const lines = plan.data ? resetLines(plan.data) : [];
  const handleOpenChange = (next: boolean) => {
    if (!next) reset.reset();
    onOpenChange(next);
  };
  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {i18n.t("Reset {{name}}?", { name: agent.name })}
          </DialogTitle>
          <DialogDescription>
            {personal
              ? i18n.t(
                  "This deletes what {{name}} has with you. You can't undo this.",
                  { name: agent.name },
                )
              : i18n.t(
                  "This deletes what {{name}} has with you. Other people's conversations and data stay. You can't undo this.",
                  { name: agent.name },
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          {plan.isPending ? (
            <LoadingRows rows={3} />
          ) : plan.error ? (
            <LoadError
              message={i18n.t(
                "Couldn't check what a reset would delete. Try again.",
              )}
              onRetry={() => void plan.refetch()}
              retrying={plan.isFetching}
            />
          ) : reset.isSuccess ? (
            <p className="text-sm">
              {i18n.t("Done. {{name}} starts fresh with you.", {
                name: agent.name,
              })}
            </p>
          ) : (
            <div className="grid gap-2 text-sm">
              {lines.length === 0 ? (
                <p>{i18n.t("There's nothing of yours to delete.")}</p>
              ) : (
                <>
                  <p>{i18n.t("This will delete:")}</p>
                  <ul className="list-disc pl-5">
                    {lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </>
              )}
              {plan.data.sharedConversationsKept > 0 ? (
                <p className="text-muted-foreground">
                  {i18n.t(
                    plan.data.sharedConversationsKept === 1
                      ? "{{count}} conversation is shared with other people or agents and will be kept."
                      : "{{count}} conversations are shared with other people or agents and will be kept.",
                    { count: plan.data.sharedConversationsKept },
                  )}
                </p>
              ) : null}
              {/* Where memory isn't offered there are no memories to keep (see `offersMemory`). */}
              {memory ? (
                <p className="text-muted-foreground">
                  {i18n.t("Memories you told an agent yourself are kept.")}
                </p>
              ) : null}
            </div>
          )}
          {reset.error ? (
            <p className="mt-2 text-destructive text-sm" role="alert">
              {reset.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            onClick={() => handleOpenChange(false)}
            size="sm"
            variant="outline"
          >
            {reset.isSuccess ? i18n.t("Close") : i18n.t("Cancel")}
          </Button>
          {reset.isSuccess ? null : (
            <Button
              disabled={!plan.data || lines.length === 0 || reset.isPending}
              onClick={() => reset.mutate(agent.id)}
              size="sm"
              variant="destructive"
            >
              {reset.isPending
                ? i18n.t("Resetting…")
                : i18n.t("Delete and reset")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * What can be done to a Bot: pin and hide (the person's own list only), duplicate, reset what it
 * has with this person, and, for whoever may manage it, delete it. The personal edition has one
 * person, so there the rows don't mention anybody else's list or conversations.
 *
 * Navigation is the caller's: hiding and deleting leave the page, duplicating opens the copy.
 */
export function ManageSection({
  agent,
  onHidden,
  onDuplicated,
  onDeleted,
}: {
  agent: AgentProfile;
  onHidden: () => void;
  onDuplicated: (copyId: string) => void;
  onDeleted: () => void;
}) {
  const setPinned = useMutation(setAgentPinnedMutationOptions(queryClient));
  const setHidden = useMutation(setAgentHiddenMutationOptions(queryClient));
  const duplicate = useMutation(duplicateAgentMutationOptions(queryClient));
  const remove = useMutation(deleteAgentMutationOptions(queryClient));
  const [resetOpen, setResetOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const memory = useOffersMemory();
  const personal = usePersonal();
  // Said only where somebody else has a list of their own.
  const onlyYours = personal ? "" : ` ${i18n.t("Only your list changes.")}`;
  const error = setPinned.error ?? setHidden.error ?? duplicate.error;
  // An administrator put it in this person's list; it stays pinned and cannot be hidden.
  const assigned = agent.assignedToMe === true;

  return (
    <PageSection title={i18n.t("Manage")}>
      {error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {error.message}
        </p>
      ) : null}
      <PageRows>
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconPin />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{i18n.t("Pinned")}</ItemTitle>
            <ItemDescription>
              {assigned
                ? i18n.t(
                    "An admin assigned it to you. It stays at the top of your agents list.",
                  )
                : agent.pinned
                  ? `${i18n.t("At the top of your agents list.")}${onlyYours}`
                  : `${i18n.t("Keep it at the top of your agents list.")}${onlyYours}`}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label={i18n.t("Pinned")}
              checked={agent.pinned || assigned}
              disabled={assigned || setPinned.isPending}
              onCheckedChange={(pinned) =>
                setPinned.mutate({ agentId: agent.id, pinned })
              }
            />
          </ItemActions>
        </Item>
        <Separator />
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconEyeOff />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{i18n.t("Hidden")}</ItemTitle>
            <ItemDescription>
              {assigned
                ? i18n.t("An admin assigned it to you. You can't hide it.")
                : agent.hidden
                  ? `${i18n.t("Under Hidden on your agents list.")}${onlyYours}`
                  : `${i18n.t("Take it off your agents list.")}${onlyYours}`}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label={i18n.t("Hidden")}
              checked={agent.hidden}
              disabled={assigned || setHidden.isPending}
              onCheckedChange={async (hidden) => {
                try {
                  await setHidden.mutateAsync({ agentId: agent.id, hidden });
                  if (hidden) onHidden();
                } catch {
                  // Surfaced inline via setHidden.error.
                }
              }}
            />
          </ItemActions>
        </Item>
        <Separator />
        <Item
          render={
            <button
              disabled={duplicate.isPending}
              onClick={async () => {
                try {
                  const copy = await duplicate.mutateAsync(agent.id);
                  onDuplicated(copy.id);
                } catch {
                  // Surfaced inline via duplicate.error.
                }
              }}
              type="button"
            />
          }
          size="sm"
        >
          <ItemMedia variant="icon">
            <IconCopy />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>
              {duplicate.isPending
                ? i18n.t("Duplicating…")
                : i18n.t("Duplicate")}
            </ItemTitle>
            <ItemDescription>
              {i18n.t(
                "Make your own copy. Its conversations and keys aren't copied.",
              )}
            </ItemDescription>
          </ItemContent>
        </Item>
        <Separator />
        <Item
          render={<button onClick={() => setResetOpen(true)} type="button" />}
          size="sm"
        >
          <ItemMedia variant="icon">
            <IconRefresh />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{i18n.t("Reset")}</ItemTitle>
            <ItemDescription>
              {/* Where memory isn't offered a Bot remembers nothing to delete (see `offersMemory`). */}
              {memory
                ? i18n.t(
                    "Delete your conversations with it, what it remembers for you, and its scheduled work. You'll see the list first.",
                  )
                : i18n.t(
                    "Delete your conversations with it and its scheduled work. You'll see the list first.",
                  )}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
        {agent.canManage ? (
          <>
            <Separator />
            <Item
              render={
                <button onClick={() => setDeleteOpen(true)} type="button" />
              }
              size="sm"
            >
              <ItemMedia variant="icon">
                <IconTrash />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{i18n.t("Delete")}</ItemTitle>
                <ItemDescription>
                  {/* A deleted Bot's conversations stay readable (channel-chat.tsx says so there). */}
                  {personal
                    ? i18n.t(
                        "Deletes it. You can still read your conversations with it. You can't undo this.",
                      )
                    : i18n.t("Deletes it for everyone. You can't undo this.")}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          </>
        ) : null}
      </PageRows>
      <ResetDialog agent={agent} onOpenChange={setResetOpen} open={resetOpen} />
      <Dialog onOpenChange={setDeleteOpen} open={deleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {i18n.t("Delete {{name}}?", { name: agent.name })}
            </DialogTitle>
            <DialogDescription>
              {personal
                ? i18n.t(
                    "You can still read your conversations with it, but it can't reply. You can't undo this.",
                  )
                : i18n.t("It's deleted for everyone. You can't undo this.")}
            </DialogDescription>
          </DialogHeader>
          {remove.error ? (
            <DialogBody className="mt-4">
              <p className="text-destructive text-sm" role="alert">
                {remove.error.message}
              </p>
            </DialogBody>
          ) : null}
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setDeleteOpen(false)}
              size="sm"
              variant="outline"
            >
              {i18n.t("Cancel")}
            </Button>
            <Button
              disabled={remove.isPending}
              onClick={async () => {
                try {
                  await remove.mutateAsync(agent.id);
                  onDeleted();
                } catch {
                  // Surfaced inline via remove.error.
                }
              }}
              size="sm"
              variant="destructive"
            >
              {remove.isPending ? i18n.t("Deleting…") : i18n.t("Delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageSection>
  );
}
