import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";

/**
 * The account's second factor (#476), as Settings reads it.
 *
 * The activation routes accept a valid session with or without a workspace role; this is the same
 * answer the dialog's first request gets, kept in one place so the button can say "on" or "turn on"
 * without guessing.
 */
export type TwoFactorStatus = {
  enabled: boolean;
  pending: boolean;
  recoveryCodesRemaining: number;
  lockedUntil: string | null;
};

export async function readTwoFactorStatus(): Promise<TwoFactorStatus> {
  const response = await client("/api/account/2fa");
  if (!response.ok)
    throw new Error(`Two-step verification answered ${response.status}.`);
  return (await response.json()) as TwoFactorStatus;
}

export const twoFactorKeys = {
  all: ["two-factor"] as const,
  status: () => [...twoFactorKeys.all, "status"] as const,
};

export function twoFactorStatusQueryOptions() {
  return queryOptions({
    queryKey: twoFactorKeys.status(),
    queryFn: readTwoFactorStatus,
    staleTime: 30_000,
  });
}
