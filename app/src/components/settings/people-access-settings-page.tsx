import { useTranslation } from "react-i18next";
import { IdentityProvidersSettings } from "@/components/admin/identity-providers-settings";
import { PeopleSettings } from "@/components/admin/people-settings";
import { PermissionsSettings } from "@/components/admin/permissions-settings";
import { WaitlistSettings } from "@/components/admin/waitlist-settings";
import { SettingsPage } from "@/components/settings/settings-page";

/**
 * People (/settings/people): members, administrators and access.
 */
export function PeopleSettingsPage() {
  const { t } = useTranslation();
  return (
    <SettingsPage pageId="people" title={t("People")}>
      <div id="pessoas">
        <PeopleSettings />
      </div>
    </SettingsPage>
  );
}

/**
 * Invitations (/settings/invitations): waitlist, invitations and access requests.
 */
export function InvitationsSettingsPage() {
  const { t } = useTranslation();
  return (
    <SettingsPage pageId="invitations" title={t("Invitations")}>
      <div id="convites">
        <WaitlistSettings />
      </div>
    </SettingsPage>
  );
}

/**
 * Permissions (/settings/permissions): what each role in the company may use.
 */
export function PermissionsSettingsPage() {
  const { t } = useTranslation();
  return (
    <SettingsPage pageId="permissions" title={t("Permissions")}>
      <div id="permissoes">
        <PermissionsSettings />
      </div>
    </SettingsPage>
  );
}

/**
 * Single sign-on (/settings/sso): the company's identity provider.
 */
export function SsoSettingsPage() {
  const { t } = useTranslation();
  return (
    <SettingsPage pageId="sso" title={t("Single sign-on")}>
      <div id="login">
        <IdentityProvidersSettings />
      </div>
    </SettingsPage>
  );
}
