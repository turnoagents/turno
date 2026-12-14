import { createFileRoute, redirect } from "@tanstack/react-router";

/** The team's approval settings moved to Settings › Company rules (#aprovacoes). */
export const Route = createFileRoute("/_authed/admin/approvals")({
  beforeLoad: () => {
    throw redirect({
      to: "/settings/company-rules",
      hash: "aprovacoes",
      replace: true,
    });
  },
});
