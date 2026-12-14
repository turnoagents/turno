/**
 * Who is connected right now, and which socket each device is using (#389, etapa 1).
 *
 * PRESENCE IS MEMORY, NOT TRUTH. A process restart forgets everyone, and `last_seen_at` in the
 * database is the source the computer screen reads: a device shown online here is a socket this
 * process is holding, and nothing else. A stale "online" that survived a deploy would be worse than
 * a minute of "last seen".
 *
 * ONE SOCKET PER DEVICE, AND THE REPLACED ONE CANNOT TAKE THE NEW ONE DOWN. The same laptop opening
 * a second tab replaces the first, and the first's `close` lands afterwards — that is how a socket
 * teardown works. Leaving by device id would then remove the connection that had just replaced it,
 * and the device would read as offline while it is connected (found in review, prova 5). So a
 * connection leaves by *its own identity*, and only if it is still the one attached.
 *
 * A REPLACED SOCKET IS NOT A REVOKED ONE. Its code is 4409 rather than 4401: 4401 means "this
 * device may not serve any more", which is what a revocation says, and an app that shows "removed
 * from the account" because a tab opened would be lying to the person.
 */
export type PresenceConnection = {
  deviceId: string;
  /** The person the device belongs to, as the store answered when it verified the token. */
  userId: string;
  /** Close the socket this connection owns, with a WebSocket close code. */
  close: (code: number, reason: string) => void;
};

/** A socket that another connection for the same device replaced. */
export const REPLACED_CLOSE_CODE = 4409;

export type PresenceHub = {
  /** Attach a connection, replacing and closing the one this device had. */
  join: (connection: PresenceConnection) => void;
  /** Detach **this** connection, and only if it is still the one attached. */
  leave: (connection: PresenceConnection) => void;
  /** Whether a device is connected to this process now. */
  online: (deviceId: string) => boolean;
  /** The devices of one person that are online now. */
  onlineOf: (userId: string) => string[];
  /** The connection a device has now, for the routes that must close it (revocation). */
  connectionOf: (deviceId: string) => PresenceConnection | undefined;
};

export function createPresenceHub(): PresenceHub {
  const byDevice = new Map<string, PresenceConnection>();
  const byUser = new Map<string, Set<string>>();

  const forget = (deviceId: string) => {
    const connection = byDevice.get(deviceId);
    if (!connection) return;
    byDevice.delete(deviceId);
    const set = byUser.get(connection.userId);
    set?.delete(deviceId);
    if (set && set.size === 0) byUser.delete(connection.userId);
  };

  return {
    join(connection) {
      const previous = byDevice.get(connection.deviceId);
      if (previous && previous !== connection) {
        forget(connection.deviceId);
        // Said why, and with its own code, so the app does not read it as a revocation.
        previous.close(REPLACED_CLOSE_CODE, "replaced");
      }
      byDevice.set(connection.deviceId, connection);
      const set = byUser.get(connection.userId) ?? new Set<string>();
      set.add(connection.deviceId);
      byUser.set(connection.userId, set);
    },
    leave(connection) {
      // By identity: a replaced socket closing must not take the current one down.
      if (byDevice.get(connection.deviceId) !== connection) return;
      forget(connection.deviceId);
    },
    online(deviceId) {
      return byDevice.has(deviceId);
    },
    onlineOf(userId) {
      return [...(byUser.get(userId) ?? [])];
    },
    connectionOf(deviceId) {
      return byDevice.get(deviceId);
    },
  };
}
