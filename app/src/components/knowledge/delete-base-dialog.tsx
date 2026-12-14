import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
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
import { knowledgeErrorText } from "@/lib/knowledge/errors";
import { deleteKnowledgeBaseMutationOptions } from "@/lib/knowledge/mutations";
import type { KnowledgeBase } from "@/lib/knowledge/types";
import { queryClient } from "@/query-client";

/**
 * The one destructive action of a base. A dialog rather than a sheet because it is a decision, not
 * a form; the original files stay where they are, only the indexed copy goes.
 */
export function DeleteBaseDialog({
  base,
  onDeleted,
  onOpenChange,
  open,
}: {
  base: KnowledgeBase;
  onDeleted: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const remove = useMutation(deleteKnowledgeBaseMutationOptions(queryClient));

  const confirm = () => {
    if (remove.isPending) return;
    setError(null);
    remove.mutate(base.id, {
      onSuccess: () => {
        onOpenChange(false);
        onDeleted();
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
    });
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t("Delete “{{name}}”?", { name: base.name })}
          </DialogTitle>
          <DialogDescription>
            {t(
              "The {{count}} documents and the search already prepared go away, and anyone using the base stops finding those passages. The original file on your computer or in Drive is not affected. This cannot be undone.",
              { count: base.documents },
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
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
            {t("Keep base")}
          </Button>
          <Button
            disabled={remove.isPending}
            onClick={confirm}
            type="button"
            variant="destructive"
          >
            {t("Delete base")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
