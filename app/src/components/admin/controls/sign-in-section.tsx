import { IconFingerprint, IconShieldLock } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { PageRows } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { ControlsSection } from "./controls-section";

/** Admin, Identity providers: whether SSO is the only way in, and directory provisioning. */
export function SignInSection() {
  const { t } = useTranslation();
  return (
    <ControlsSection
      description={
        <>
          {t(
            "Addresses configured by the administrator can always use social sign-in as an emergency way in. Each of those sign-ins shows in Audit.",
          )}
          <details className="mt-2 text-xs">
            <summary className="cursor-pointer text-primary underline-offset-2 hover:underline">
              {t("See how to configure")}
            </summary>
            <p className="mt-2 text-muted-foreground">
              {t("This is set in the server environment as")}{" "}
              <code className="rounded bg-muted px-1 font-mono">
                INITIAL_ADMIN_EMAILS
              </code>
              .
            </p>
          </details>
        </>
      }
      title={t("Sign-in")}
    >
      {({ data, setSetting, saving }) => (
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconShieldLock />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t("Require SSO")}</ItemTitle>
              <ItemDescription>
                {data.settings.ssoRequired
                  ? t(
                      "People can only sign in through a registered SAML or OpenID Connect provider.",
                    )
                  : t(
                      "People can also sign in with Google, Microsoft or Okta.",
                    )}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label={t("Require SSO")}
                checked={data.settings.ssoRequired}
                disabled={saving}
                onCheckedChange={(checked) =>
                  setSetting("ssoRequired", checked)
                }
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconFingerprint />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t("SCIM provisioning")}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {data.scim.configured
                  ? t(
                      "Directory provisioning is on. Deprovisioning ends sessions, blocks the address, retires connector credentials and stops their computers.",
                    )
                  : t(
                      "Directory provisioning is off. An administrator can configure it.",
                    )}
                <details className="mt-2 text-xs">
                  <summary className="cursor-pointer text-primary underline-offset-2 hover:underline">
                    {t("See how to configure")}
                  </summary>
                  <p className="mt-2 text-muted-foreground">
                    {t("This is set in the server environment as")}{" "}
                    <code className="rounded bg-muted px-1 font-mono">
                      SCIM_BEARER_TOKEN
                    </code>{" "}
                    {t("and")}{" "}
                    <code className="rounded bg-muted px-1 font-mono">
                      BETTER_AUTH_URL
                    </code>
                    .
                  </p>
                </details>
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <span className="text-muted-foreground text-sm">
                {data.scim.configured ? t("On") : t("Off")}
              </span>
            </ItemActions>
          </Item>
        </PageRows>
      )}
    </ControlsSection>
  );
}
