import { createFileRoute } from "@tanstack/react-router";
import { ApprovalsSettingsPage } from "@/components/settings/approvals-settings-page";

/** Settings › Approvals and limits (#358, page 3). */
export const Route = createFileRoute("/_authed/settings/approvals")({
  component: ApprovalsSettingsPage,
});
