import { createFileRoute, redirect } from "@tanstack/react-router";

/** Company skills moved to Settings › Skills (#empresa). */
export const Route = createFileRoute("/_authed/admin/skills")({
  beforeLoad: () => {
    throw redirect({
      to: "/settings/skills",
      hash: "empresa",
      replace: true,
    });
  },
});
