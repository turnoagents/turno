import { createFileRoute } from "@tanstack/react-router";
import { SettingsRedirect } from "@/components/settings/settings-redirect";

export const Route = createFileRoute("/_authed/settings/browsers")({
  component: () => (
    <SettingsRedirect hash="navegadores" to="/settings/computer" />
  ),
});
