/**
 * Turning remote access off for a person, and closing what was already open.
 *
 * The screen's emergency switch (`DELETE /api/computers/phones/remote`) calls this. The account's
 * factor being disabled used to call it too; since 28/11 the 2FA is optional and independent, so it
 * no longer turns remote access off. The order matters — persist the switch first, then close the
 * sockets — so a socket that reconnects in the same instant is refused by `authenticate` instead of
 * finding a window where the flag is still on.
 */

import type { RemoteSurfaceService } from "./service";
import { closeRemoteSockets } from "./sockets";

export async function disableRemoteForPerson(
  service: Pick<RemoteSurfaceService, "list" | "setRemoteAccess">,
  userId: string,
  reason = "two-factor disabled",
): Promise<{ closed: number }> {
  const devices = await service.list({ id: userId });
  await service.setRemoteAccess({ id: userId }, false);
  let closed = 0;
  for (const device of devices)
    closed += closeRemoteSockets(device.id, 4403, reason);
  return { closed };
}
