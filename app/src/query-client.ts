import { QueryClient } from "@tanstack/react-query";
import { ClientError } from "@/lib/client";

/**
 * How long a read stays fresh before a screen asks the server again (#401, CEO 21/11: "the app is
 * slow when I click between tabs").
 *
 * Left at TanStack's default of 0, every read was stale the moment it arrived, so going back to a
 * tab refetched everything it shows and the tab waited on the network each time. Thirty seconds
 * lets a tab you just left come back at once from what is already here.
 *
 * WHAT STAYS CORRECT. A change the person makes still shows at once: mutations invalidate their
 * queries, and an invalidated query refetches whatever its staleTime. Reads that must never be
 * served from memory say so themselves with `staleTime: 0` (plugin access, connection checks,
 * learning events, the approval inbox), and polling reads keep their own `refetchInterval`.
 */
export const DEFAULT_STALE_TIME_MS = 30_000;

/**
 * A server that is restarting, not a server that said no (#419, CEO 21/11: during a publish the
 * sidebar showed "Couldn't load your agents. Reload the page." and stayed there until the page was
 * reloaded).
 *
 * WHAT COUNTS AS A BLIP. The request never got an answer (`fetch` throws a TypeError when the
 * connection is refused or dropped) or a proxy answered for a server that is not up yet: 502, 503,
 * 504 with no JSON body of the app's own. Those are retried with a growing wait, 1, 2, 4, 8 and 15 seconds, about 30 seconds in all,
 * which covers a restart of around ten seconds with room to spare. The whole time the query is
 * still pending, so each screen draws its loading state, not its error.
 *
 * WHAT IS NOT. 401 and 403 are answers: retrying a refusal only delays the sign-in or the "you
 * can't" a person needs to see. They are never retried. Any other failure keeps the one retry the
 * app had before.
 *
 * Reads that set their own `retry` (the accounts screens say `retry: false` on purpose) keep it.
 */
export const BLIP_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];

export function isServerBlip(error: unknown): boolean {
  if (error instanceof ClientError) {
    // A gateway answering for a server that is not up has no JSON of its own. When the app itself
    // sent `{ error }` with a 502/503, that is a deliberate "unavailable here", which several
    // screens draw as a state of their own (`isServiceUnavailable`); waiting 30 s would only slow
    // them down.
    return (
      (error.status === 502 || error.status === 503 || error.status === 504) &&
      error.body === undefined
    );
  }
  return error instanceof TypeError;
}

export function shouldRetryQuery(failureCount: number, error: unknown) {
  if (error instanceof ClientError) {
    if (error.status === 401 || error.status === 403) return false;
  }
  if (isServerBlip(error)) return failureCount < BLIP_RETRY_DELAYS_MS.length;
  return failureCount < 1;
}

export function queryRetryDelay(failureCount: number, error: unknown) {
  if (!isServerBlip(error)) return 1_000;
  return BLIP_RETRY_DELAYS_MS[
    Math.min(failureCount, BLIP_RETRY_DELAYS_MS.length - 1)
  ];
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: shouldRetryQuery,
      retryDelay: queryRetryDelay,
      // Only a read that is stuck on an error asks again when the tab comes back; a read that has
      // its data keeps the calm it had (it is still refreshed when it goes stale elsewhere).
      // Coming back online refetches every stale or failed read, which is TanStack's own default.
      refetchOnWindowFocus: (query) => query.state.status === "error",
      refetchOnReconnect: true,
      staleTime: DEFAULT_STALE_TIME_MS,
    },
  },
});
