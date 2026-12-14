import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { client } from "@/lib/client";

export type HostFolderGrant = {
  id: string;
  botId: string;
  actorId: string;
  displayName: string;
  /** The canonical path on the person's computer, when the desktop sent it (#206). */
  root?: string;
  revoked?: boolean;
  ownerName?: string;
  ownerEmail?: string;
};

export type HostAccessPendingOperation = {
  operationId: string;
  kind?:
    | "choose_folder"
    | "list_files"
    | "read_file"
    | "write_file"
    | "run_command"
    | "cancel"
    | "stop";
  botId: string;
  actorId?: string;
  displayName?: string;
  writable?: boolean;
  ownerName?: string;
  ownerEmail?: string;
  status?: "pending" | "approved" | "refused";
  /** When the server gives up on the answer, as milliseconds since the epoch (#562). */
  expiresAt?: number;
};

/**
 * A folder operation this Bot is waiting on the person to approve on this Mac, if there is one
 * (#562). Used when a conversation's stream goes quiet: the native dialog can outlast the
 * runtime's liveness check, and stopping the run there made "Allow once" look broken. The status
 * route is the browser's own authenticated read, and it never touches the desktop.
 */
export async function pendingHostApproval(
  botId: string,
): Promise<{ expiresAt: number | null } | null> {
  try {
    const response = await client("/api/host-access", {
      fallback: "Folder access could not be checked.",
    });
    const status = (await response.json()) as HostAccessStatus;
    const operation = status.pending.find(
      (pending) =>
        pending.botId === botId &&
        pending.kind !== "cancel" &&
        pending.kind !== "stop",
    );
    return operation ? { expiresAt: operation.expiresAt ?? null } : null;
  } catch {
    return null;
  }
}

export type HostAccessStatus = {
  connected: boolean;
  /**
   * Whether this OpenBot runs in OpenBot Desktop, the only thing that can open folders on this
   * computer. Absent from a server that predates it, which is read as yes.
   */
  desktop?: boolean;
  grants: HostFolderGrant[];
  pending: HostAccessPendingOperation[];
  /**
   * Whether this member may give a folder new (#551). Absent from a server that predates it; the
   * screen keeps its old behaviour. The server still rechecks on the POST.
   */
  policy?: {
    canGrantFolders: boolean;
    reason: "admin" | "use_bots" | "local_computer" | "unavailable" | null;
    writesAlwaysAsk: true;
  };
};

export const hostAccessKeys = {
  all: ["host-access"] as const,
  status: () => ["host-access", "status"] as const,
};

function invalidateHostAccess(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: hostAccessKeys.all });
}

export function hostAccessQueryOptions() {
  return queryOptions({
    queryKey: hostAccessKeys.status(),
    refetchInterval: 2_000,
    queryFn: (): Promise<HostAccessStatus> =>
      client("/api/host-access", {
        fallback: "Folder access could not be loaded.",
      }).then((response) => response.json()),
  });
}

export function requestHostFolderGrantMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (variables: { botId: string }): Promise<unknown> =>
      client("/api/host-access/grants", {
        method: "POST",
        body: { botId: variables.botId },
        fallback: "The desktop app could not open the folder chooser.",
      }).then((response) => response.json()),
    onSuccess: () => invalidateHostAccess(queryClient),
    onError: () => invalidateHostAccess(queryClient),
  });
}

export function revokeHostFolderGrantMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { grantId: string }) => {
      await client(
        `/api/host-access/grants/${encodeURIComponent(variables.grantId)}`,
        {
          method: "DELETE",
          fallback: "Access to that folder could not be revoked.",
        },
      );
    },
    onSuccess: () => invalidateHostAccess(queryClient),
  });
}

export function stopHostAccessMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async () => {
      await client("/api/host-access/stop", {
        method: "POST",
        fallback: "Folder access could not be stopped.",
      });
    },
    onSuccess: () => invalidateHostAccess(queryClient),
  });
}
