/**
 * The boot: what a page does when it is a phone looking at a computer.
 *
 * The CEO's decision (27/11) made this shorter than it was. There is no code to type and no words to
 * compare: the person signs in, the account lists their computers, the phone pins each computer's key
 * the first time it sees it, and the computer approves the phone once. So the boot is:
 *
 * 1. ask the account for the person's computers;
 * 2. check the chosen one against the key this phone saw before — a different key is refused here,
 *    before a socket is opened, whatever the central says;
 * 3. take a short-lived signalling token, join the room, offer, authenticate, and install the shims
 *    only when the handshake says `direct` or `relay`.
 *
 * A device the computer has never approved stops at `pending`, which is the screen that says "waiting
 * for approval on your computer". Nothing about that approval happens here, or on the central: it is
 * the computer's own backend, which is the point.
 */
import type { Identity } from "./identity";
import { installRemoteTransport, remoteTransport } from "./install";
import { RemoteLink } from "./link";
import type { LinkSnapshot } from "./route";
import {
  fetchComputers,
  fetchSignalingToken,
  openSignalingSocket,
  type SignalingCredentials,
} from "./signaling";
import { type Computer, type TrustStore, trustComputer } from "./trust";

export type BootOptions = {
  identity: Identity;
  appVersion: string;
  /** Where the computer keys this phone has seen are kept. */
  trust: TrustStore;
  /**
   * The person's computers, from the account. Injected by tests; by default it is
   * `GET /v1/computers`.
   */
  listComputers?: () => Promise<Computer[]>;
  /** The page's own `fetch`, carrying the session cookie for the token route. */
  post: typeof fetch;
  onSnapshot: (snapshot: LinkSnapshot) => void;
  /** Which computer to use when the account has more than one; the first by default. */
  choose?: (computers: Computer[]) => Computer | undefined;
  /** Injected by tests; the browser's own socket otherwise. */
  socket?: (url: string) => WebSocket;
  /** Injected by tests, so a token does not need a server. */
  credentials?: () => Promise<SignalingCredentials>;
  /**
   * The peer factory. Injected by tests; the browser's own `RTCPeerConnection` otherwise.
   *
   * The relay proof is the one caller that needs it: it forces `iceTransportPolicy: "relay"` so a
   * `direct` answer would mean the test never reached TURN.
   */
  createPeer?: (configuration: RTCConfiguration) => RTCPeerConnection;
  /** Grace window (ms) before an absent computer is reported as `asleep`. */
  asleepAfterMs?: number;
};

/**
 * Connects the page to the person's computer.
 *
 * Returns `undefined` when there is nothing to connect to — no computer on the account, or a key
 * that is not the one this phone saw before. In the second case the snapshot says `identity-changed`,
 * which is the screen that asks a person to look at what changed; in the first, the screen says the
 * account has no computer yet.
 */
export async function startRemote(
  options: BootOptions,
): Promise<RemoteLink | undefined> {
  const computers = options.listComputers
    ? await options.listComputers()
    : await computersFromAccount(options.post, options);
  if (!computers || computers.length === 0) return undefined;
  const computer = (options.choose ?? ((list) => list[0]))(computers);
  if (!computer) return undefined;

  const verdict = await trustComputer(options.trust, computer);
  if (!verdict.ok) {
    // Refused before any socket: a computer whose key changed is either reinstalled or substituted,
    // and only a person can tell those apart.
    options.onSnapshot({
      state: "identity-changed",
      route: "unknown",
      reason: "the computer's key is not the one this phone saw first",
    });
    return undefined;
  }

  // The shims go in only after `auth-ok`: a request routed to a channel that has not proved itself
  // would be asking an unapproved peer for the person's data. `direct` and `relay` are reported only
  // once the handshake has finished, and `error`, `refused` and `pending` mean it has not. When the
  // link later rebuilds, the transport swaps to the new proved mux — and clears it while a new
  // channel is still authenticating so nothing ever touches an unproved mux.
  let transportInstalled = false;
  const onSnapshot = (snapshot: LinkSnapshot) => {
    if (snapshot.state === "direct" || snapshot.state === "relay") {
      const mux = link.authenticatedMux;
      if (mux) {
        installRemoteTransport(mux);
        transportInstalled = true;
      }
    } else if (transportInstalled) {
      remoteTransport()?.swapMux(undefined);
    }
    options.onSnapshot(snapshot);
  };

  const link: RemoteLink = new RemoteLink({
    identity: options.identity,
    appVersion: options.appVersion,
    ...(options.createPeer ? { createPeer: options.createPeer } : {}),
    ...(options.asleepAfterMs !== undefined
      ? { asleepAfterMs: options.asleepAfterMs }
      : {}),
    onSnapshot,
    openSignaling: async () => {
      const credentials = options.credentials
        ? await options.credentials()
        : await fetchSignalingToken(options.post, options.identity.deviceId);
      if ("kind" in credentials) {
        if (credentials.kind === "two-factor")
          options.onSnapshot({
            state: "two-factor",
            route: "unknown",
            reason: "two_factor_required",
          });
        throw new Error(
          credentials.kind === "signed-out"
            ? "Your sign-in has ended."
            : credentials.kind === "two-factor"
              ? "Turn on 2-step verification to use your computer from here."
              : "The signalling service is not answering.",
        );
      }
      return openSignalingSocket(
        credentials,
        {
          deviceId: options.identity.deviceId,
          computerId: computer.computerId,
        },
        options.socket ? { socket: options.socket } : {},
      );
    },
  });

  await link.connect();
  return link;
}

/** The account's list, or nothing when it cannot be read — never an empty list by accident. */
async function computersFromAccount(
  post: typeof fetch,
  options: BootOptions,
): Promise<Computer[] | undefined> {
  const listed = await fetchComputers(post, options.identity.deviceId);
  if (Array.isArray(listed)) return listed;
  if (listed.kind === "two-factor")
    options.onSnapshot({
      state: "two-factor",
      route: "unknown",
      reason: "two_factor_required",
    });
  return undefined;
}

/** Whether the screen should offer to try again: the states that are not a settled answer. */
export function canRetry(state: LinkSnapshot["state"]): boolean {
  return state === "off" || state === "error" || state === "refused";
}
