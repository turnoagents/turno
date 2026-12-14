import { IconKey, IconTrash } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { Separator } from "@/components/ui/separator";
import {
  removeSecret,
  replaceSecret,
  secretKeys,
  secretsQueryOptions,
  type VaultSecret,
} from "@/lib/secrets/queries";

/**
 * The secrets a person saved for their Bots, in Settings › Keys.
 *
 * WHAT IT SHOWS. The name the command reads, what it is for, whether it serves every Bot or one, and
 * when it was last used. Never the value: a saved secret cannot be read back, by this screen or by
 * anybody — that is the promise the card makes.
 *
 * WHAT IT DOES. Replace a value (the only way to change one), and remove it. Both reload the list
 * from the server rather than patching it here, because the server is the one that knows whether the
 * new value was accepted.
 */
export function SavedSecrets() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const secrets = useQuery(secretsQueryOptions());
  const [editingIds, setEditingIds] = useState<Record<string, boolean>>({});
  const [draftsById, setDraftsById] = useState<Record<string, string>>({});
  const [savingById, setSavingById] = useState<Record<string, boolean>>({});
  const [replaceErrorById, setReplaceErrorById] = useState<
    Record<string, boolean>
  >({});
  const [confirming, setConfirming] = useState<string | null>(null);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: secretKeys.list() });
  const remove = useMutation({
    mutationFn: (id: string) => removeSecret(id),
    onSuccess: () => {
      setConfirming(null);
      void refresh();
    },
  });

  const handleReplace = async (id: string) => {
    const value = draftsById[id] ?? "";
    if (!value.trim() || savingById[id]) return;
    setSavingById((current) => ({ ...current, [id]: true }));
    setReplaceErrorById((current) => {
      if (!(id in current)) return current;
      const copy = { ...current };
      delete copy[id];
      return copy;
    });
    try {
      await replaceSecret(id, value);
      setEditingIds((current) => {
        const copy = { ...current };
        delete copy[id];
        return copy;
      });
      setDraftsById((current) => {
        const copy = { ...current };
        delete copy[id];
        return copy;
      });
      void refresh();
    } catch {
      setReplaceErrorById((current) => ({ ...current, [id]: true }));
    } finally {
      setSavingById((current) => {
        const copy = { ...current };
        delete copy[id];
        return copy;
      });
    }
  };

  const when = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, {
      day: "2-digit",
      month: "2-digit",
    }).format(new Date(iso));

  const hasReplaceError = Object.keys(replaceErrorById).length > 0;

  return (
    <PageSection title={t("Saved secrets")}>
      <p className="text-muted-foreground text-sm">
        {t(
          "Only the agents its scope names receive the value. On a shared computer, another agent can read the file while the task runs.",
        )}
      </p>
      {secrets.isPending ? (
        <LoadingRows className="mt-4" rows={3} />
      ) : secrets.error ? (
        <LoadError
          className="mt-4"
          message={t("Couldn't load your saved secrets.")}
          onRetry={() => void secrets.refetch()}
          retrying={secrets.isFetching}
        />
      ) : secrets.data?.length === 0 ? (
        <PageEmpty icon={IconKey} title={t("No secrets saved yet")}>
          {t(
            "When an agent needs a key, it asks in the conversation and what you save appears here.",
          )}
        </PageEmpty>
      ) : (
        <PageRows>
          {secrets.data?.map((secret, index) => {
            const isEditing = Boolean(editingIds[secret.id]);
            const isSaving = Boolean(savingById[secret.id]);
            const secretDraft = draftsById[secret.id] ?? "";
            return (
              <StaggerItem index={index} key={secret.id}>
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{secret.title}</ItemTitle>
                    <ItemDescription>
                      {secret.name} ·{" "}
                      {secret.scope === "agent"
                        ? t("This agent only")
                        : t("All your agents")}
                      {secret.lastUsedAt
                        ? ` · ${t("last used {{when}}", {
                            when: when(secret.lastUsedAt),
                          })}`
                        : ` · ${t("not used yet")}`}
                    </ItemDescription>
                    {secret.scope === "agent" ? (
                      /*
                       * The scope decides who the server delivers the value to. It does not make the
                       * materialised file unreadable to another Bot sharing the computer, and a label
                       * that stopped at "this Bot only" would promise exactly that.
                       */
                      <p className="text-left text-xs text-muted-foreground">
                        {t(
                          "Delivered only to this agent; other agents on the same computer can read the file while the task runs.",
                        )}
                      </p>
                    ) : null}
                  </ItemContent>
                  <ItemActions>
                    {isEditing ? (
                      <>
                        <Input
                          aria-label={t("New value for {{name}}", {
                            name: secret.name,
                          })}
                          autoComplete="new-password"
                          className="h-8 w-48"
                          disabled={isSaving}
                          onChange={(event) =>
                            setDraftsById((current) => ({
                              ...current,
                              [secret.id]: event.target.value,
                            }))
                          }
                          placeholder={t("New value")}
                          type="password"
                          value={secretDraft}
                        />
                        <Button
                          disabled={!secretDraft.trim() || isSaving}
                          onClick={() => void handleReplace(secret.id)}
                          size="sm"
                        >
                          {isSaving ? t("Saving…") : t("Save")}
                        </Button>
                        <Button
                          disabled={isSaving}
                          onClick={() => {
                            setReplaceErrorById((current) => {
                              const copy = { ...current };
                              delete copy[secret.id];
                              return copy;
                            });
                            setEditingIds((current) => {
                              const copy = { ...current };
                              delete copy[secret.id];
                              return copy;
                            });
                            setDraftsById((current) => {
                              const copy = { ...current };
                              delete copy[secret.id];
                              return copy;
                            });
                          }}
                          size="sm"
                          variant="ghost"
                        >
                          {t("Cancel")}
                        </Button>
                      </>
                    ) : confirming === secret.id ? (
                      <>
                        <Button
                          disabled={remove.isPending}
                          onClick={() => remove.mutate(secret.id)}
                          size="sm"
                          variant="destructive"
                        >
                          {remove.isPending ? t("Removing…") : t("Remove")}
                        </Button>
                        <Button
                          onClick={() => {
                            remove.reset();
                            setConfirming(null);
                          }}
                          size="sm"
                          variant="ghost"
                        >
                          {t("Cancel")}
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          onClick={() => {
                            remove.reset();
                            setConfirming(null);
                            setReplaceErrorById((current) => {
                              const copy = { ...current };
                              delete copy[secret.id];
                              return copy;
                            });
                            setEditingIds((current) => ({
                              ...current,
                              [secret.id]: true,
                            }));
                            setDraftsById((current) => ({
                              ...current,
                              [secret.id]: current[secret.id] ?? "",
                            }));
                          }}
                          size="sm"
                          variant="outline"
                        >
                          {t("Replace")}
                        </Button>
                        <Button
                          aria-label={t("Remove {{name}}", {
                            name: secret.name,
                          })}
                          onClick={() => {
                            remove.reset();
                            setConfirming(secret.id);
                          }}
                          size="icon-sm"
                          variant="ghost"
                        >
                          <IconTrash />
                        </Button>
                      </>
                    )}
                  </ItemActions>
                </Item>
                {index !== (secrets.data?.length ?? 0) - 1 && <Separator />}
              </StaggerItem>
            );
          })}
        </PageRows>
      )}
      {hasReplaceError || remove.error ? (
        <p className="mt-3 text-destructive text-sm" role="alert">
          {t("That didn't work. Try again in a moment.")}
        </p>
      ) : null}
    </PageSection>
  );
}

/** Kept exported for the page's own list: one row per secret, in the order the server returns. */
export type { VaultSecret };
