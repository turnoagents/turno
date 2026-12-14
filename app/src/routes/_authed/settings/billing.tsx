import { createFileRoute } from "@tanstack/react-router";
import { BillingSettingsPage } from "@/components/settings/billing-settings-page";

/** Settings › Plan and billing (#845). */
export const Route = createFileRoute("/_authed/settings/billing")({
  component: BillingSettingsPage,
});
