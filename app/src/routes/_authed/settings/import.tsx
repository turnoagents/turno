import { createFileRoute } from "@tanstack/react-router";
import { ImportSettingsPage } from "@/components/settings/ai-settings-page";

/** Settings › Import (#845). */
export const Route = createFileRoute("/_authed/settings/import")({
  component: ImportSettingsPage,
});
