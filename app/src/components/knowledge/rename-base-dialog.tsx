import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { knowledgeErrorText } from "@/lib/knowledge/errors";
import { renameKnowledgeBaseMutationOptions } from "@/lib/knowledge/mutations";
import type { KnowledgeBase } from "@/lib/knowledge/types";
import { queryClient } from "@/query-client";

export function RenameBaseDialog({
  base,
  onOpenChange,
  open,
}: {
  base: KnowledgeBase;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(base.name);
  const [description, setDescription] = useState(base.description);
  const [error, setError] = useState<string | null>(null);
  const rename = useMutation(renameKnowledgeBaseMutationOptions(queryClient));

  useEffect(() => {
    if (!open) return;
    setName(base.name);
    setDescription(base.description);
    setError(null);
  }, [base.description, base.name, open]);

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed || rename.isPending) return;
    setError(null);
    rename.mutate(
      {
        baseId: base.id,
        changes: {
          name: trimmed,
          description: description.trim(),
        },
      },
      {
        onSuccess: () => onOpenChange(false),
        onError: (reason) => {
          const code =
            typeof reason === "object" && reason !== null && "code" in reason
              ? String((reason as { code: unknown }).code)
              : null;
          setError(
            knowledgeErrorText(
              code,
              reason instanceof Error ? reason.message : null,
            ),
          );
        },
      },
    );
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Rename base")}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <Field>
            <FieldLabel htmlFor="knowledge-rename-name">{t("Name")}</FieldLabel>
            <Input
              autoFocus
              id="knowledge-rename-name"
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
              value={name}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="knowledge-rename-description">
              {t("Description (optional)")}
            </FieldLabel>
            <Textarea
              id="knowledge-rename-description"
              maxLength={1_000}
              onChange={(event) => setDescription(event.target.value)}
              rows={3}
              value={description}
            />
          </Field>
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("Cancel")}
          </Button>
          <Button
            disabled={!name.trim() || rename.isPending}
            onClick={submit}
            type="button"
          >
            {t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
