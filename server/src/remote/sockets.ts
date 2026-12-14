/**
 * The remote device's live sockets (#302).
 *
 * A revoked or paused device must lose its open WebSockets at once, not only the next request:
 * another device's revocation is a security event, and a socket that keeps streaming after it is a
 * gap. The server keeps a small set per device id, filled at the upgrade and emptied on close, and
 * the revoke/pause routes call {@link closeRemoteSockets}.
 *
 * The registry is per process and holds only the socket objects, never the device key, the bridge
 * secret or any traffic.
 */

export type RemoteSocket = {
  close(code?: number, reason?: string): void;
};

const byDevice = new Map<string, Set<RemoteSocket>>();

/** Registers an open socket for a device; returns the unregisters to call on close. */
export function registerRemoteSocket(
  deviceId: string,
  socket: RemoteSocket,
): () => void {
  let set = byDevice.get(deviceId);
  if (!set) {
    set = new Set();
    byDevice.set(deviceId, set);
  }
  set.add(socket);
  return () => {
    const current = byDevice.get(deviceId);
    if (!current) return;
    current.delete(socket);
    if (current.size === 0) byDevice.delete(deviceId);
  };
}

/** Closes every open socket of a device and returns how many were closed. */
export function closeRemoteSockets(
  deviceId: string,
  code = 4403,
  reason = "device disconnected",
): number {
  const set = byDevice.get(deviceId);
  if (!set) return 0;
  byDevice.delete(deviceId);
  let closed = 0;
  for (const socket of set) {
    try {
      socket.close(code, reason);
      closed++;
    } catch {
      // A socket already closing is not a reason to leave the others open.
    }
  }
  return closed;
}

/** Test seam: how many sockets a device holds. */
export function remoteSocketCount(deviceId: string): number {
  return byDevice.get(deviceId)?.size ?? 0;
}
