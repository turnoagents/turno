import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { KnowledgeNote } from "@/components/knowledge/status";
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
import { reindexKnowledgeBaseMutationOptions } from "@/lib/knowledge/mutations";
import type { KnowledgeBase } from "@/lib/knowledge/types";
import { queryClient } from "@/query-client";

/**
 * "Change search" is really "prepare this base again": the model and the provider live on the
 * account, and the server owns the choice. The dialog explains what is on and offers the one safe
 * action, with the path to the account when there is none.
 */
export function SearchDialog({
  base,
  onOpenChange,
  open,
}: {
  base: KnowledgeBase;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const reindex = useMutation(reindexKnowledgeBaseMutationOptions(queryClient));
  const ready = base.embedding.status === "ready";
  const accountPath =
    base.scope === "company" ? "/admin/providers" : "/settings/ai";

  useEffect(() => {
    if (open) setError(null);
  }, [open]);

  const prepare = () => {
    if (reindex.isPending) return;
    setError(null);
    reindex.mutate(
      { baseId: base.id },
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
          <DialogTitle>{t("Search in this base")}</DialogTitle>
          <DialogDescription>
            {ready
              ? t(
                  "This base searches by meaning and by exact words, using {{provider}} · {{model}}.",
                  {
                    provider: base.embedding.provider ?? "",
                    model: base.embedding.model ?? "",
                  },
                )
              : t(
                  "This base searches by exact words only. Connecting an account adds search by meaning.",
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <KnowledgeNote>
            {base.scope === "company"
              ? t(
                  "A company base uses the company's account. Without one, search still works by exact words.",
                )
              : t(
                  "A base of your own uses your account. Without one, search still works by exact words.",
                )}
          </KnowledgeNote>
          <p className="text-sm">
            {t(
              "Prepare the base again when the account changes, so the new search covers every document.",
            )}{" "}
            <Link className="underline underline-offset-2" to={accountPath}>
              {base.scope === "company"
                ? t("Open the company accounts")
                : t("Open Settings › AI")}
            </Link>
          </p>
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
            {t("Close")}
          </Button>
          <Button
            disabled={reindex.isPending || base.documents === 0}
            onClick={prepare}
            type="button"
          >
            {t("Prepare again")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
