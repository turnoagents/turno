import type {
  IceServerDescription,
  IceServersFor,
  IceServersHello,
} from "../signaling/service";
import {
  DEFAULT_STUN_URL,
  issueTurnCredential,
  type TurnUsageStore,
} from "./usage";

/**
 * The ICE list in the signaling hello (#302). STUN is always ours; TURN is a short-lived
 * credential for this device when the installation has a TURN secret. The daily-limit refusal
 * travels in the same hello so the phone can stop asking without treating it as a connection
 * failure. A device id coturn cannot name (space/colon) still gets STUN.
 */
export function createIceServersFor(options: {
  store: TurnUsageStore;
  turnSecret?: string;
  now?: () => number;
  stunUrl?: string;
  /**
   * The TURN addresses to hand out. Production uses the defaults; a local proof (and a staging host
   * with its own coturn) overrides them with `TURN_URLS`, comma-separated.
   */
  turnUrls?: string[];
}): IceServersFor {
  const stunUrl = options.stunUrl ?? DEFAULT_STUN_URL;
  return (deviceId: string): IceServersHello => {
    const iceServers: IceServerDescription[] = [{ urls: [stunUrl] }];
    if (!options.turnSecret) return { iceServers };
    try {
      const issued = issueTurnCredential({
        store: options.store,
        secret: options.turnSecret,
        deviceId,
        ...(options.now ? { now: options.now() } : {}),
        ...(options.turnUrls ? { urls: options.turnUrls } : {}),
      });
      if (issued.ok) {
        iceServers.push({
          urls: issued.value.urls,
          username: issued.value.username,
          credential: issued.value.credential,
        });
      } else {
        return { iceServers, turnLimit: issued };
      }
    } catch {
      // An id that coturn cannot name still gets STUN; never break the hello.
    }
    return { iceServers };
  };
}
