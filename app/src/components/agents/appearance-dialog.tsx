import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type AvatarChoice,
  AvatarPicker,
} from "@/components/agents/avatar-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  removeAvatarMutationOptions,
  uploadAvatarMutationOptions,
} from "@/lib/agents/avatar";
import { profileUpdateInput } from "@/lib/agents/form";
import { updateAgentMutationOptions } from "@/lib/agents/mutations";
import type { AgentProfile } from "@/lib/agents/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";

/**
 * "Change look" on a Bot's page: the face (colour and gaze) or a picture, for whoever may manage it
 * and only where the deployment announces `agentAvatar`. Nothing is sent until Save.
 */
export function AppearanceButton({ agent }: { agent: AgentProfile }) {
  const { t } = useTranslation();
  const enabled =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.agentAvatar === true;
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<AvatarChoice>(null);
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const upload = useMutation(uploadAvatarMutationOptions(queryClient));
  const remove = useMutation(removeAvatarMutationOptions(queryClient));
  if (!enabled || !agent.canManage) return null;
  const busy = update.isPending || upload.isPending || remove.isPending;
  const error = update.error ?? upload.error ?? remove.error;

  const save = async () => {
    if (!choice) return setOpen(false);
    if (choice.kind === "image") {
      await upload.mutateAsync({ agentId: agent.id, image: choice.image });
    } else {
      // A chosen face replaces a picture: the picture goes, then the seed is written.
      if (agent.avatarImageUrl) await remove.mutateAsync(agent.id);
      await update.mutateAsync({
        agentId: agent.id,
        input: profileUpdateInput(agent, { avatarSeed: choice.seed }),
      });
    }
    setChoice(null);
    setOpen(false);
  };

  return (
    <Dialog
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setChoice(null);
      }}
      open={open}
    >
      <DialogTrigger
        render={
          <Button
            className="-ml-2.5 w-fit"
            data-testid="change-look"
            size="sm"
            variant="ghost"
          />
        }
      >
        {t("Change look")}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("How {{name}} looks", { name: agent.name })}
          </DialogTitle>
          <DialogDescription>
            {t("Shown in the list, in conversations and in Explore agents.")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          <AvatarPicker
            currentImageUrl={agent.avatarImageUrl}
            currentSeed={agent.avatarSeed}
            name={agent.name}
            onChange={setChoice}
            onRemoveImage={() =>
              void remove.mutateAsync(agent.id).then(() => setOpen(false))
            }
          />
          {error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            onClick={() => setOpen(false)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("Cancel")}
          </Button>
          <Button
            disabled={busy || choice === null}
            onClick={() => void save()}
            size="sm"
            type="button"
          >
            {busy ? t("Saving…") : t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
