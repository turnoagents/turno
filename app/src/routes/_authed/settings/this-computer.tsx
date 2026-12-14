import { createFileRoute } from "@tanstack/react-router";
import { SettingsRedirect } from "@/components/settings/settings-redirect";

export const Route = createFileRoute("/_authed/settings/this-computer")({
  component: () => (
    <SettingsRedirect hash="este-computador" to="/settings/computer" />
  ),
});
