import { IconBuildingBank, IconTrash } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { SignInSection } from "@/components/admin/controls/sign-in-section";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import {
  deleteIdentityProviderMutationOptions,
  type IdentityProviderInput,
  registerIdentityProviderMutationOptions,
} from "@/lib/identity-providers/mutations";
import { identityProviderListQueryOptions } from "@/lib/identity-providers/queries";
import { queryClient } from "@/query-client";

const EMPTY = {
  protocol: "saml" as "saml" | "oidc",
  providerId: "",
  domain: "",
  issuer: "",
  entryPoint: "",
  metadata: "",
  clientId: "",
  clientSecret: "",
};

/**
 * THE CONTENT of Admin Single sign-on, without its Settings shell (#358).
 *
 * The old `/admin/identity-providers` route renders it under `SettingsPage`; the new People and
 * access page embeds the same component. The Add a provider button is here because its dialog is.
 */
export function IdentityProvidersSettings() {
  const { t } = useTranslation();
  const providers = useQuery(identityProviderListQueryOptions());
  const register = useMutation(
    registerIdentityProviderMutationOptions(queryClient),
  );
  const remove = useMutation(
    deleteIdentityProviderMutationOptions(queryClient),
  );
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(EMPTY);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const formId = useId();

  // A removal failure belongs on the page: there is no dialog to put it in. A registration failure
  // is shown inside the dialog instead, where the person who caused it is looking.
  const failure = remove.error;

  function submit(submission: React.FormEvent) {
    submission.preventDefault();
    const nextProblems: Record<string, string> = {};
    if (!draft.providerId.trim())
      nextProblems.providerId = t("Enter a name for this provider.");
    if (!draft.domain.trim())
      nextProblems.domain = t("Enter the email domain it serves.");
    if (!draft.issuer.trim())
      nextProblems.issuer = t("Enter the issuer address.");
    if (draft.protocol === "saml") {
      if (!draft.entryPoint.trim())
        nextProblems.entryPoint = t("Enter the sign-on URL.");
      if (!draft.metadata.trim())
        nextProblems.metadata = t("Paste the metadata XML.");
    } else {
      if (!draft.clientId.trim())
        nextProblems.clientId = t("Enter the client ID.");
      if (!draft.clientSecret.trim())
        nextProblems.clientSecret = t("Enter the client secret.");
    }
    setProblems(nextProblems);
    if (Object.keys(nextProblems).length > 0) return;
    const input: IdentityProviderInput =
      draft.protocol === "saml"
        ? {
            protocol: "saml",
            providerId: draft.providerId,
            domain: draft.domain,
            issuer: draft.issuer,
            entryPoint: draft.entryPoint,
            metadata: draft.metadata,
          }
        : {
            protocol: "oidc",
            providerId: draft.providerId,
            domain: draft.domain,
            issuer: draft.issuer,
            clientId: draft.clientId,
            clientSecret: draft.clientSecret,
          };

    register.mutate(input, {
      onSuccess: () => {
        setDraft(EMPTY);
        setProblems({});
        setOpen(false);
      },
    });
  }

  return (
    <>
      <PageSection
        action={
          /*
            THE ACTION SITS IN THE SECTION HEADER, as the design draws it: the button adds to the
            list right below it, and the dialog it opens lives in this component.
          */
          <Button
            onClick={() => {
              setProblems({});
              setOpen(true);
            }}
            size="sm"
          >
            {t("Add a provider")}
          </Button>
        }
        description={t(
          "Google, Microsoft and Okta are set in the environment. They don't show here.",
        )}
        title={t("Registered")}
      >
        {failure ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failure.message}
          </p>
        ) : null}
        {providers.isPending ? null : providers.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {t("Couldn't load identity providers. Reload the page.")}
          </p>
        ) : providers.data?.length === 0 ? (
          <PageEmpty
            action={
              <Button
                onClick={() => {
                  setProblems({});
                  setOpen(true);
                }}
                size="sm"
                variant="outline"
              >
                {t("Add a provider")}
              </Button>
            }
            icon={IconBuildingBank}
            title={t("No identity providers yet")}
          >
            {t("Use the metadata from your identity team.")}
          </PageEmpty>
        ) : (
          <PageRows>
            {providers.data?.map((provider, index) => (
              <StaggerItem index={index} key={provider.providerId}>
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconBuildingBank />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{provider.providerId}</ItemTitle>
                    <ItemDescription>
                      {provider.protocol.toUpperCase()} · {provider.domain} ·{" "}
                      {provider.issuer}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(provider.providerId)}
                      size="sm"
                      variant="destructive"
                    >
                      <IconTrash />
                      {t("Remove")}
                    </Button>
                  </ItemActions>
                </Item>
                {index !== (providers.data?.length ?? 0) - 1 && <Separator />}
              </StaggerItem>
            ))}
          </PageRows>
        )}
      </PageSection>
      <SignInSection />

      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Add an identity provider")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="mt-4 space-y-4 overflow-y-auto">
            {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
                direct child of DialogContent and keeps scrolling. */}
            <form
              className="flex flex-col gap-4"
              id={formId}
              noValidate
              onSubmit={submit}
            >
              <div className="flex gap-2">
                {(["saml", "oidc"] as const).map((protocol) => (
                  <Button
                    key={protocol}
                    onClick={() => setDraft({ ...draft, protocol })}
                    size="sm"
                    type="button"
                    variant={
                      draft.protocol === protocol ? "default" : "outline"
                    }
                  >
                    {protocol.toUpperCase()}
                  </Button>
                ))}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="providerId">{t("Name")}</Label>
                <Input
                  aria-invalid={problems.providerId ? true : undefined}
                  id="providerId"
                  onChange={(event) =>
                    setDraft({ ...draft, providerId: event.target.value })
                  }
                  placeholder="acme-okta"
                  required
                  value={draft.providerId}
                />
                {problems.providerId ? (
                  <p className="text-destructive text-sm" role="alert">
                    {problems.providerId}
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="domain">{t("Email domain")}</Label>
                <Input
                  aria-invalid={problems.domain ? true : undefined}
                  id="domain"
                  onChange={(event) =>
                    setDraft({ ...draft, domain: event.target.value })
                  }
                  placeholder="acme.com"
                  required
                  value={draft.domain}
                />
                {problems.domain ? (
                  <p className="text-destructive text-sm" role="alert">
                    {problems.domain}
                  </p>
                ) : null}
                {/* Said out loud because it is the field that decides who this applies to. */}
                <p className="text-muted-foreground text-xs">
                  {t(
                    "Anybody with an address at this domain signs in here. Separate several with commas.",
                  )}
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="issuer">{t("Issuer")}</Label>
                <Input
                  aria-invalid={problems.issuer ? true : undefined}
                  id="issuer"
                  onChange={(event) =>
                    setDraft({ ...draft, issuer: event.target.value })
                  }
                  placeholder="https://acme.okta.com"
                  required
                  type="url"
                  value={draft.issuer}
                />
                {problems.issuer ? (
                  <p className="text-destructive text-sm" role="alert">
                    {problems.issuer}
                  </p>
                ) : null}
              </div>

              {draft.protocol === "saml" ? (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="entryPoint">{t("Sign-on URL")}</Label>
                    <Input
                      aria-invalid={problems.entryPoint ? true : undefined}
                      id="entryPoint"
                      onChange={(event) =>
                        setDraft({ ...draft, entryPoint: event.target.value })
                      }
                      placeholder="https://acme.okta.com/app/.../sso/saml"
                      required
                      type="url"
                      value={draft.entryPoint}
                    />
                    {problems.entryPoint ? (
                      <p className="text-destructive text-sm" role="alert">
                        {problems.entryPoint}
                      </p>
                    ) : null}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="metadata">{t("Metadata XML")}</Label>
                    <Textarea
                      aria-invalid={problems.metadata ? true : undefined}
                      className="font-mono text-xs"
                      id="metadata"
                      onChange={(event) =>
                        setDraft({ ...draft, metadata: event.target.value })
                      }
                      placeholder="<EntityDescriptor …>"
                      required
                      rows={6}
                      value={draft.metadata}
                    />
                    {problems.metadata ? (
                      <p className="text-destructive text-sm" role="alert">
                        {problems.metadata}
                      </p>
                    ) : null}
                    <p className="text-muted-foreground text-xs">
                      {t(
                        "The file from your identity team. It includes the signing certificate.",
                      )}
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="clientId">{t("Client ID")}</Label>
                    <Input
                      aria-invalid={problems.clientId ? true : undefined}
                      id="clientId"
                      onChange={(event) =>
                        setDraft({ ...draft, clientId: event.target.value })
                      }
                      required
                      value={draft.clientId}
                    />
                    {problems.clientId ? (
                      <p className="text-destructive text-sm" role="alert">
                        {problems.clientId}
                      </p>
                    ) : null}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="clientSecret">{t("Client secret")}</Label>
                    <Input
                      aria-invalid={problems.clientSecret ? true : undefined}
                      id="clientSecret"
                      onChange={(event) =>
                        setDraft({ ...draft, clientSecret: event.target.value })
                      }
                      required
                      type="password"
                      value={draft.clientSecret}
                    />
                    {problems.clientSecret ? (
                      <p className="text-destructive text-sm" role="alert">
                        {problems.clientSecret}
                      </p>
                    ) : null}
                  </div>
                </>
              )}
            </form>
            {/*
                Here as well as on the page behind, because while this is open the page behind it is
                not visible. A registration refused by the identity provider or by Better Auth left
                the dialog sitting there unchanged, which reads as the button not working.
              */}
            {register.error ? (
              <p className="text-destructive text-sm" role="alert">
                {register.error.message}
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
              Cancel
            </Button>
            <Button
              disabled={register.isPending}
              form={formId}
              size="sm"
              type="submit"
            >
              {register.isPending ? t("Adding…") : t("Add")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
