import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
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
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { createSubjectMutationOptions } from "@/lib/channels/mutations";
import { queryClient } from "@/query-client";

/** The server's cap on a chosen name (`MAX_CHOSEN_TITLE_GRAPHEMES`), so the field stops where it does. */
const MAX_NAME_LENGTH = 60;

/**
 * "New subject" from a Bot's menu (CEO, 15/11): a conversation of its own with that Bot, named
 * before it opens.
 *
 * A subject is never the default. "+" and the Bot's row go to its main conversation; this is the one
 * place a second conversation with the same Bot is made on purpose, so it asks for a name first. An
 * empty name is not allowed: a subject without one would be indistinguishable from the main one in
 * the list, which is the confusion the whole split exists to end.
 */
export function NewSubjectDialog({
  agent,
  open,
  onOpenChange,
  onDone,
}: {
  agent: { id: string; name: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called once the subject exists and the page is on its way there (closes the phone's drawer). */
  onDone?: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const formId = useId();
  const create = useMutation(createSubjectMutationOptions(queryClient));
  const { reset } = create;
  const [name, setName] = useState("");

  // Every opening starts empty, and a refusal from the last one is not news about this one.
  useEffect(() => {
    if (open) {
      setName("");
      reset();
    }
  }, [open, reset]);

  const submit = async () => {
    const title = name.trim();
    if (!title) return;
    try {
      const channel = await create.mutateAsync({ agentId: agent.id, title });
      onOpenChange(false);
      onDone?.();
      await navigate({
        to: "/channel/$channelId",
        params: { channelId: channel.id },
      });
    } catch {
      // The error is on the mutation and drawn below; staying open says "not done".
    }
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent data-testid="app-new-subject">
        <DialogHeader>
          <DialogTitle>{t("New subject")}</DialogTitle>
          <DialogDescription>
            {t(
              "A subject is a separate conversation with {{name}}, with the same memory and instructions.",
              { name: agent.name },
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4">
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              if (!create.isPending) void submit();
            }}
          >
            <Field>
              <FieldLabel htmlFor={`${formId}-name`}>
                {t("Subject name")}
              </FieldLabel>
              <Input
                autoComplete="off"
                disabled={create.isPending}
                id={`${formId}-name`}
                maxLength={MAX_NAME_LENGTH}
                onChange={(event) => {
                  setName(event.target.value);
                  reset();
                }}
                placeholder={t("What is it about?")}
                required
                value={name}
              />
            </Field>
          </form>
          {create.error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {create.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            {t("Cancel")}
          </Button>
          <Button
            disabled={create.isPending || name.trim() === ""}
            form={formId}
            size="sm"
            type="submit"
          >
            {create.isPending ? t("Creating…") : t("Create subject")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
