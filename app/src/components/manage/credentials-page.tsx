import { IconKey, IconPlus } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { SavedSecrets } from "@/components/settings/saved-secrets";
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
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useIsMobile } from "@/hooks/use-mobile";
import { revokeCredentialMutationOptions } from "@/lib/credentials/mutations";
import {
  type CredentialStatus,
  credentialListQueryOptions,
} from "@/lib/credentials/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useManagePaths } from "@/lib/manage-paths";

export function CredentialsPage({
  /** The person's own saved secrets, which belong to the personal side only (#358). */
  secrets = true,
}: {
  secrets?: boolean;
} = {}) {
  const { t } = useTranslation();
  const embedded = useEmbeddedSettings();
  const paths = useManagePaths();
  // Called Keys in the personal edition, which links here from Connections too.
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const queryClient = useQueryClient();
  const phone = useIsMobile();
  const credentials = useQuery(credentialListQueryOptions());
  const revokeCredential = useMutation(
    revokeCredentialMutationOptions(queryClient),
  );
  /** The one asked about before it is revoked, kept while the dialog closes so its title holds. */
  const [revoking, setRevoking] = useState<CredentialStatus | null>(null);
  const [asking, setAsking] = useState(false);
  const noun = t(personal ? "key" : "credential");

  const description = personal
    ? t(
        "API keys and tokens your apps and models use. A saved key can't be viewed again.",
      )
    : t(
        "Manage this deployment’s keys and tokens. Saved secrets cannot be viewed again.",
      );
  const add = (
    // Its own screen, `credentials_.new.tsx`, which says why the form is not on this page.
    <Button
      render={(props) => <Link {...props} {...paths.newCredential()} />}
      size="sm"
    >
      <IconPlus />
      {t("Add credential")}
    </Button>
  );
  // An empty list offers the button itself; a list of rows carries one in the section header, or
  // under the card on a phone, as the design draws each (#358).
  const hasCredentials = (credentials.data?.length ?? 0) > 0;
  return (
    <SettingsPage description={description} title={t(paths.credentialsLabel)}>
      <PageSection
        action={!phone && hasCredentials ? add : undefined}
        description={embedded ? description : undefined}
        title={t("Saved credentials")}
      >
        {credentials.isPending ? null : credentials.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {t("Couldn't load credentials. Reload the page.")}
          </p>
        ) : credentials.data?.length === 0 ? (
          <PageEmpty
            action={
              <Button
                render={(props) => (
                  <Link {...props} {...paths.newCredential()} />
                )}
                size="sm"
                variant="outline"
              >
                <IconPlus />
                {t("Add credential")}
              </Button>
            }
            icon={IconKey}
            title={t("No credentials yet")}
          >
            {t("Keys and tokens for models and connectors are kept here.")}
          </PageEmpty>
        ) : (
          <PageRows>
            {credentials.data?.map((credential, index) => (
              <StaggerItem index={index} key={credential.id}>
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{credential.provider}</ItemTitle>
                    <ItemDescription>
                      {t(credential.kind === "model" ? "Model" : "Connector")} ·{" "}
                      {credential.keyId} ·{" "}
                      {credential.revokedAt ? t("revoked") : t("active")}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      disabled={
                        Boolean(credential.revokedAt) ||
                        revokeCredential.isPending
                      }
                      onClick={() => {
                        revokeCredential.reset();
                        setRevoking(credential);
                        setAsking(true);
                      }}
                      size="sm"
                      variant="outline"
                    >
                      {t("Revoke")}
                    </Button>
                  </ItemActions>
                </Item>
                {index !== (credentials.data?.length ?? 0) - 1 && <Separator />}
              </StaggerItem>
            ))}
          </PageRows>
        )}
      </PageSection>
      <ConfirmDialog
        action={t("Revoke")}
        error={revokeCredential.error}
        onConfirm={() => {
          if (!revoking) return;
          revokeCredential.mutate(revoking.id, {
            onSuccess: () => setAsking(false),
          });
        }}
        onOpenChange={setAsking}
        open={asking}
        pending={revokeCredential.isPending}
        pendingAction={t("Revoking…")}
        title={t("Revoke the {{provider}} {{noun}}?", {
          provider: revoking?.provider ?? "",
          noun,
        })}
      >
        <p>
          {t(
            "Anything that uses this {{noun}} stops working right away. You can't undo this.",
            { noun },
          )}
        </p>
      </ConfirmDialog>
      {phone && hasCredentials ? <div className="mt-3">{add}</div> : null}
      {/*
       * The person's own secrets, from the chat cards. Their own section rather than mixed with the
       * deployment's credentials above: one list is the administrator's halves, the other is what the
       * person saved for their Bots, and the actions differ (a credential is revoked, a secret is
       * replaced or removed).
       */}
      {secrets ? <SavedSecrets /> : null}
    </SettingsPage>
  );
}
