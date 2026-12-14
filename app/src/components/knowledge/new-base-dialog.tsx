import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import { knowledgeErrorText } from "@/lib/knowledge/errors";
import { createKnowledgeBaseMutationOptions } from "@/lib/knowledge/mutations";
import type { KnowledgeBase, KnowledgeScope } from "@/lib/knowledge/types";
import { queryClient } from "@/query-client";

/**
 * "New base". The personal choice is the default; the company choice exists only for an
 * administrator, because only an administrator can create a base everybody shares.
 */
export function NewBaseDialog({
  canCreateCompany,
  onCreated,
  onOpenChange,
  open,
}: {
  canCreateCompany: boolean;
  onCreated: (base: KnowledgeBase) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [scope, setScope] = useState<KnowledgeScope>("person");
  const [error, setError] = useState<string | null>(null);
  const create = useMutation(createKnowledgeBaseMutationOptions(queryClient));

  useEffect(() => {
    if (!open) return;
    setName("");
    setDescription("");
    setScope("person");
    setError(null);
  }, [open]);

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed || create.isPending) return;
    setError(null);
    create.mutate(
      {
        name: trimmed,
        scope,
        ...(description.trim() ? { description: description.trim() } : {}),
      },
      {
        onSuccess: (base) => {
          onOpenChange(false);
          onCreated(base);
        },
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
          <DialogTitle>{t("New base")}</DialogTitle>
          <DialogDescription>
            {t(
              "A base is a folder of documents the agent checks when it needs them.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field>
            <FieldLabel htmlFor="knowledge-base-name">{t("Name")}</FieldLabel>
            <Input
              autoFocus
              id="knowledge-base-name"
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
              placeholder={t("Site documents")}
              value={name}
            />
          </Field>
          <div className="flex flex-col gap-2">
            <span className="font-medium text-sm">{t("Who it is for")}</span>
            <fieldset
              className={
                canCreateCompany
                  ? "m-0 grid grid-cols-2 gap-1 rounded-lg border border-border p-1"
                  : "m-0 grid grid-cols-1 gap-1 rounded-lg border border-border p-1"
              }
            >
              <legend className="sr-only">{t("Who it is for")}</legend>
              <button
                aria-pressed={scope === "person"}
                className="rounded-md px-3 py-2 text-sm aria-pressed:bg-muted aria-pressed:font-medium"
                onClick={() => setScope("person")}
                type="button"
              >
                {t("Only for me")}
              </button>
              {canCreateCompany ? (
                <button
                  aria-pressed={scope === "company"}
                  className="rounded-md px-3 py-2 text-sm aria-pressed:bg-muted aria-pressed:font-medium"
                  onClick={() => setScope("company")}
                  type="button"
                >
                  {t("For the company")}
                </button>
              ) : null}
            </fieldset>
            <p className="text-muted-foreground text-xs leading-relaxed">
              {scope === "person"
                ? t(
                    "A base of your own keeps its documents on your account and never appears for anybody else.",
                  )
                : t(
                    "A company base is shared by the agents an administrator links. Only administrators create or delete one.",
                  )}
            </p>
          </div>
          <Field>
            <FieldLabel htmlFor="knowledge-base-description">
              {t("Description (optional)")}
            </FieldLabel>
            <Textarea
              id="knowledge-base-description"
              maxLength={1_000}
              onChange={(event) => setDescription(event.target.value)}
              placeholder={t("Contracts, manuals, spreadsheets")}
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
            disabled={!name.trim() || create.isPending}
            onClick={submit}
            type="button"
          >
            {t("Create base")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
