import { createFileRoute, redirect } from "@tanstack/react-router";

/** Company UI components moved to Settings › Skills (#empresa). */
export const Route = createFileRoute("/_authed/admin/components/")({
  beforeLoad: () => {
    throw redirect({
      to: "/settings/skills",
      hash: "empresa",
      replace: true,
    });
  },
});
