import { createFileRoute, Navigate, useSearch } from "@tanstack/react-router";
import { z } from "zod";

/**
 * Admin's Audit, now Settings › Activity (#empresa), preserving `?bot=`.
 */
export const Route = createFileRoute("/_authed/admin/audit")({
  validateSearch: z.object({ bot: z.string().optional() }),
  component: AdminAuditRedirect,
});

function AdminAuditRedirect() {
  const { bot } = useSearch({ strict: false }) as { bot?: string };
  return (
    <Navigate
      hash="empresa"
      replace
      search={(bot ? { bot } : {}) as never}
      to="/settings/activity"
    />
  );
}
