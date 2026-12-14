import { IconKey, IconLockOff, IconTrash } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { UnavailableState } from "@/components/layout/unavailable";
import {
  SettingsPage,
  useEmbeddedSettings,
} from "@/components/settings/settings-page";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import i18n from "@/i18n";
import { isServiceUnavailable } from "@/lib/client";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { deleteSavedLoginMutationOptions } from "@/lib/passwords/mutations";
import { savedLoginsQueryOptions } from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";

/**
 * The logins you saved from a private sign-in form.
 *
 * The site and username only: a password is write-only, and this page can delete one but never show
 * it. A saved login is used only when you confirm it in a sign-in form.
 *
 * Under Settings. The personal edition calls it Saved logins, and links to it from Connections too.
 * Inside page 6 of the redesign it is the "Senhas e logins" tab, and the words its own page header
 * carried move down into the section (#358).
 */
export function PasswordsPage() {
  const { t } = useTranslation();
  const embedded = useEmbeddedSettings();
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const logins = useQuery(savedLoginsQueryOptions());
  const remove = useMutation(deleteSavedLoginMutationOptions(queryClient));
  /** The login asked about before it is deleted, kept while the dialog closes. */
  const [forgetting, setForgetting] = useState<{
    id: string;
    origin: string;
  } | null>(null);
  const [asking, setAsking] = useState(false);
  return (
    <SettingsPage
      title={personal ? t("Saved logins") : t("Passwords and logins")}
      description={t(
        "Manage saved website logins. Agents cannot see your passwords, and you approve each use.",
      )}
    >
      <PageSection
        description={
          embedded
            ? t(
                "Manage saved website logins. Agents cannot see your passwords, and you approve each use.",
              )
            : undefined
        }
        title={embedded || !personal ? t("Saved logins") : undefined}
      >
        {logins.isPending ? null : logins.error ? (
          isServiceUnavailable(logins.error) ? (
            <UnavailableState title={t("Passwords are unavailable")}>
              {t(
                "This installation doesn't run the saved-passwords service, so there are no logins to manage here.",
              )}
            </UnavailableState>
          ) : (
            <p className="text-destructive text-sm" role="alert">
              {t("Couldn't load your passwords. Reload the page.")}
            </p>
          )
        ) : !logins.data.passwordManager ? (
          <PageEmpty icon={IconLockOff} title={t("Saved passwords are off")}>
            {t(
              "An admin turned them off. Your logins are kept but won't be offered.",
            )}
          </PageEmpty>
        ) : logins.data.logins.length === 0 ? (
          <PageEmpty icon={IconKey} title={t("No saved logins yet")}>
            {t(
              "Choose Save to Passwords when you sign an agent in to a website.",
            )}
          </PageEmpty>
        ) : (
          <PageRows>
            {logins.data.logins.map((login, index) => (
              <div key={login.id}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconKey />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{login.origin}</ItemTitle>
                    <ItemDescription>
                      {login.username}
                      {login.lastUsedAt
                        ? ` · ${t("last used {{date}}", {
                            date: new Date(login.lastUsedAt).toLocaleDateString(
                              i18n.language,
                              { day: "numeric", month: "short" },
                            ),
                          })}`
                        : ` · ${t("never used")}`}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      aria-label={t("Delete login for {{origin}}", {
                        origin: login.origin,
                      })}
                      size="sm"
                      variant="ghost"
                      disabled={remove.isPending}
                      onClick={() => {
                        remove.reset();
                        setForgetting({
                          id: login.id,
                          origin: login.origin,
                        });
                        setAsking(true);
                      }}
                    >
                      <IconTrash />
                    </Button>
                  </ItemActions>
                </Item>
              </div>
            ))}
          </PageRows>
        )}
        {!asking && remove.error ? (
          <p className="mt-2 text-destructive text-sm" role="alert">
            {remove.error.message}
          </p>
        ) : null}
        <ConfirmDialog
          action={t("Delete")}
          error={remove.error}
          onConfirm={() => {
            if (!forgetting) return;
            remove.mutate(forgetting.id, { onSuccess: () => setAsking(false) });
          }}
          onOpenChange={setAsking}
          open={asking}
          pending={remove.isPending}
          pendingAction={t("Deleting…")}
          title={t("Delete your login for {{origin}}?", {
            origin: forgetting?.origin ?? t("this site"),
          })}
        >
          <p>
            {t(
              "Bots can't sign in with it anymore. You can't undo this, but you can save it again the next time you sign a Bot in.",
            )}
          </p>
        </ConfirmDialog>
      </PageSection>
    </SettingsPage>
  );
}
