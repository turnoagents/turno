import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The old Admin Setup address, now the Setup section of Settings › Overview (#configuracao).
 */
export const Route = createFileRoute("/_authed/admin/setup")({
  beforeLoad: () => {
    throw redirect({
      to: "/settings/company",
      hash: "configuracao",
      replace: true,
    });
  },
});
