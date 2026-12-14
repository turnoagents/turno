import { createFileRoute } from "@tanstack/react-router";
import { AiSettingsPage } from "@/components/settings/ai-settings-page";

/** Settings › AI accounts and usage (#358, page 2). */
export const Route = createFileRoute("/_authed/settings/ai")({
  component: AiSettingsPage,
});
