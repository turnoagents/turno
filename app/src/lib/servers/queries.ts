import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { ClientError, tryClient } from "@/lib/client";

/**
 * One server the account keeps (#392, #103), as `GET /api/servers` returns it. `online` is the
 * server's own last contact, five minutes behind at most, and is derived by the server rather than
 * by a call to it.
 */
export type AccountServer = {
  id: string;
  name: string;
  address: string;
  kind: "other" | "hosted" | "this-computer";
  version: string | null;
  lastSeenAt: string | null;
  createdAt: string;
  online: boolean;
};

export const accountServerKeys = {
  all: ["account-servers"] as const,
};

/**
 * The account's servers, for the Servers menu on both web and Mac desktop.
 *
 * Silence, not an error, when the route is not there: a deployment whose account side is not this
 * one leaves `/api/servers` unmounted, and a menu that cannot list servers is still a menu that
 * can add one. A 404 or a refusal therefore reads as an empty list.
 */
export function accountServersQueryOptions() {
  return queryOptions({
    queryKey: accountServerKeys.all,
    staleTime: 30_000,
    retry: false,
    queryFn: async (): Promise<AccountServer[]> => {
      const response = await tryClient("/api/servers");
      if (!response.ok) return [];
      const body = (await response.json().catch(() => null)) as {
        servers?: unknown;
      } | null;
      if (!Array.isArray(body?.servers)) return [];
      return body.servers.flatMap((entry): AccountServer[] => {
        if (!entry || typeof entry !== "object") return [];
        const server = entry as Record<string, unknown>;
        if (
          typeof server.id !== "string" ||
          typeof server.address !== "string" ||
          typeof server.name !== "string"
        ) {
          return [];
        }
        return [
          {
            id: server.id,
            name: server.name,
            address: server.address,
            kind:
              server.kind === "hosted" || server.kind === "this-computer"
                ? server.kind
                : "other",
            version: typeof server.version === "string" ? server.version : null,
            lastSeenAt:
              typeof server.lastSeenAt === "string" ? server.lastSeenAt : null,
            createdAt:
              typeof server.createdAt === "string"
                ? server.createdAt
                : new Date(0).toISOString(),
            online: server.online === true,
          },
        ];
      });
    },
  });
}

/** Remove an external server from the account (`DELETE /api/servers/:id`). */
export function removeAccountServerMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (serverId: string): Promise<void> => {
      const response = await tryClient(
        `/api/servers/${encodeURIComponent(serverId)}`,
        { method: "DELETE" },
      );
      if (!response.ok && response.status !== 204) {
        throw new ClientError(
          response.status,
          "Couldn't remove that server. Try again.",
        );
      }
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: accountServerKeys.all,
      });
    },
  });
}
