import { Navigate } from "@tanstack/react-router";

/**
 * Sends a legacy Settings/Admin address to its new flat Settings item (and optional `#section-id`).
 */
export function SettingsRedirect({
  to,
  hash,
  search,
}: {
  to: string;
  hash?: string;
  search?: Record<string, unknown>;
}) {
  return (
    <Navigate
      hash={hash}
      replace
      search={(search ?? {}) as never}
      to={to as never}
    />
  );
}
