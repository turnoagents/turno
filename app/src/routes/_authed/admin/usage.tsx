import { createFileRoute } from "@tanstack/react-router";
import { AdminUsagePage } from "@/components/usage/admin-usage";

/** Admin › Usage and costs: usage by agent and person, model prices, the exchange rate and each agent's limit. */
export const Route = createFileRoute("/_authed/admin/usage")({
  component: AdminUsagePage,
});
