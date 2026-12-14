import { createFileRoute } from "@tanstack/react-router";
import { UsageSettingsPage } from "@/components/settings/ai-settings-page";

/** Settings › Usage and spend (#845). */
export const Route = createFileRoute("/_authed/settings/usage")({
  component: UsageSettingsPage,
});
