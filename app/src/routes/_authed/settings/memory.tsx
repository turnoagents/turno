import { createFileRoute } from "@tanstack/react-router";
import { MemorySettingsPage } from "@/components/settings/memory-settings-page";

/** Settings › Memory and skills (#358, page 4). */
export const Route = createFileRoute("/_authed/settings/memory")({
  component: MemorySettingsPage,
});
