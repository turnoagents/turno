import { createFileRoute } from "@tanstack/react-router";
import { AddServerTab } from "@/components/servers/add-server-tab";

export const Route = createFileRoute("/_authed/_app/servers_/add")({
  component: AddServerTab,
});
