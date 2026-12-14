import { createFileRoute } from "@tanstack/react-router";
import { PasswordsSettingsPage } from "@/components/settings/credentials-settings-page";

/** Settings › Passwords and logins (#845). */
export const Route = createFileRoute("/_authed/settings/passwords")({
  component: PasswordsSettingsPage,
});
