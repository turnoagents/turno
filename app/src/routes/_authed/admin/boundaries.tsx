import { createFileRoute, redirect } from "@tanstack/react-router";

/** Limits moved to Settings › Company rules (#limites). */
export const Route = createFileRoute("/_authed/admin/boundaries")({
  beforeLoad: () => {
    throw redirect({
      to: "/settings/company-rules",
      hash: "limites",
      replace: true,
    });
  },
});
