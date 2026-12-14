import { createFileRoute } from "@tanstack/react-router";
import { SettingsRedirect } from "@/components/settings/settings-redirect";

/**
 * The old components gallery list, now the Development section of Settings › About (#845).
 */
export const Route = createFileRoute("/_authed/settings/components-gallery/")({
  component: () => (
    <SettingsRedirect hash="desenvolvimento" to="/settings/about" />
  ),
});
