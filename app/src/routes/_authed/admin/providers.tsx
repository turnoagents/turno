import { createFileRoute } from "@tanstack/react-router";
import { ProvidersPage } from "@/components/admin/providers-page";

export const Route = createFileRoute("/_authed/admin/providers")({
  component: ProvidersPage,
});
