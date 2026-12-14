import { createFileRoute } from "@tanstack/react-router";
import { ServersPage } from "@/components/servers/servers-page";

export const Route = createFileRoute("/_authed/_app/servers")({
  component: ServersPage,
});
