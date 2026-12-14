export interface VisibilityTarget {
  readonly provenance?: string | null;
  readonly source?: string | null;
  readonly visibility?: string | null;
  readonly ownerUserId?: string | null;
}

export const SERVER_NOT_FOUND_ERROR = "Server not found.";

/**
 * True when an MCP server is restricted to "Only me" (`visibility = "private"`).
 */
export function isPrivateCustomServer(
  server: VisibilityTarget | null | undefined,
): boolean {
  return Boolean(server && server.visibility === "private");
}

/**
 * True when a user actor must not see or interact with `server`.
 * A private server exists ONLY for its owner (`ownerUserId`), not even for admins.
 */
export function privateServerHiddenFrom(
  server: VisibilityTarget | null | undefined,
  actorId: string | null | undefined,
): boolean {
  if (!isPrivateCustomServer(server)) return false;
  if (!actorId || !server?.ownerUserId) return true;
  return server.ownerUserId !== actorId;
}

/**
 * True when a Bot must not see, hold, or execute tools from `server`.
 * A private server exists ONLY for Bots whose owner (`agent_profiles.owner_user_id`)
 * is the server's `ownerUserId`. Unowned Bots (`botOwnerUserId == null`) are excluded.
 */
export function privateServerHiddenFromBot(
  server: VisibilityTarget | null | undefined,
  botOwnerUserId: string | null | undefined,
): boolean {
  if (!isPrivateCustomServer(server)) return false;
  if (!botOwnerUserId || !server?.ownerUserId) return true;
  return server.ownerUserId !== botOwnerUserId;
}
