/**
 * What the screen is allowed to say about the connection.
 *
 * The route is read, never guessed: `getStats()` names the candidate pair that carries the media,
 * and that pair says whether the bytes are going straight to the computer or through the relay. A
 * screen that said "direct" because it hoped so would be the one lie this feature cannot afford —
 * "via relay" is slower and costs the person's quota, and they are entitled to see it.
 */
import type { Mux } from "./mux";

/** The states the supervisor on the computer uses, so the two ends name the same thing. */
export type LinkState =
  | "off"
  /** Signed in, waiting for the computer's person to press Allow. */
  | "pending"
  /** The computer said no, or the request expired. */
  | "refused"
  /** The computer's key is not the one this phone saw the first time. */
  | "identity-changed"
  /** The account has not turned 2-step verification on, which remote access requires (#476). */
  | "two-factor"
  | "connecting"
  | "direct"
  | "relay"
  /** The computer is asleep or absent; cached conversations stay readable and messages wait locally. */
  | "asleep"
  | "paused"
  | "error";

/** Where the bytes are going, as far as the browser will say. */
export type Route = "direct" | "relay" | "unknown";

/**
 * What the central says when the TURN allowance for this device is spent for the day.
 *
 * The limit is on the relay, not on the connection: the direct path is untouched, so the link must
 * keep trying it and must not ask for a credential again until `retryAt`. A screen that showed the
 * generic "connecting" forever, or that asked in a loop, would be the silent failure this exists to
 * prevent.
 */
export type TurnLimit = {
  code: "turn_daily_limit";
  message: string;
  /** Epoch milliseconds. */
  retryAt: number;
  usedBytes?: number;
  limitBytes?: number;
};

/** The refusal, when it is this one. Anything else is a different problem. */
export function parseTurnLimit(body: unknown): TurnLimit | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as Record<string, unknown>;
  if (record.code !== "turn_daily_limit") return undefined;
  // The central's HTTP/hello contract writes ISO-8601; older clients sent epoch milliseconds.
  const rawRetryAt = record.retryAt;
  const retryAt =
    typeof rawRetryAt === "number"
      ? rawRetryAt
      : typeof rawRetryAt === "string"
        ? Date.parse(rawRetryAt)
        : 0;
  return {
    code: "turn_daily_limit",
    message:
      typeof record.message === "string"
        ? record.message
        : "The TURN allowance for today is spent.",
    retryAt: Number.isFinite(retryAt) ? retryAt : 0,
    ...(typeof record.usedBytes === "number"
      ? { usedBytes: record.usedBytes }
      : {}),
    ...(typeof record.limitBytes === "number"
      ? { limitBytes: record.limitBytes }
      : {}),
  };
}

/** What the screen reads. */
export type LinkSnapshot = {
  state: LinkState;
  route: Route;
  /** The candidate pair, for the log: `relay/tcp -> host/udp`. */
  path?: string;
  /** Why it is not connected, when it is not. */
  reason?: string;
  /** Set while the day's TURN allowance is spent; the direct path keeps working. */
  turnLimit?: TurnLimit;
  /** For `pending`: when the request on the computer stops being valid, epoch milliseconds. */
  approvalExpiresAt?: number;
};

/**
 * The selected pair's route, from the browser's own statistics.
 *
 * A relay candidate on either side means the TURN server is carrying it: that is the definition, and
 * it does not matter which end needed it. Anything else that is connected is direct — a host pair on
 * the same Wi-Fi, or a server-reflexive pair across two networks that happened to open a path.
 */
/** The fields of the statistics this file reads, named here because the DOM lib varies. */
type PairStat = {
  id: string;
  type: string;
  selected?: boolean;
  nominated?: boolean;
  state?: string;
  localCandidateId?: string;
  remoteCandidateId?: string;
};

type CandidateStat = {
  id: string;
  type: string;
  candidateType?: string;
  protocol?: string;
};

export async function selectedRoute(peer: RTCPeerConnection): Promise<{
  route: Route;
  path?: string;
}> {
  let report: RTCStatsReport;
  try {
    report = await peer.getStats();
  } catch {
    return { route: "unknown" };
  }
  const pairs = new Map<string, PairStat>();
  const candidates = new Map<string, CandidateStat>();
  report.forEach((entry) => {
    const stat = entry as unknown as PairStat & CandidateStat;
    if (stat.type === "candidate-pair") pairs.set(stat.id, stat);
    if (stat.type === "local-candidate" || stat.type === "remote-candidate")
      candidates.set(stat.id, stat);
  });
  const chosen =
    [...pairs.values()].find((pair) => pair.selected) ??
    [...pairs.values()].find(
      (pair) => pair.nominated && pair.state === "succeeded",
    );
  if (!chosen) return { route: "unknown" };
  const local = candidates.get(chosen.localCandidateId ?? "");
  const remote = candidates.get(chosen.remoteCandidateId ?? "");
  const relay =
    local?.candidateType === "relay" || remote?.candidateType === "relay";
  const describe = (candidate?: CandidateStat) => {
    if (!candidate) return "?";
    const protocol = candidate.protocol ?? "?";
    return `${candidate.candidateType ?? "?"}/${protocol}`;
  };
  return {
    route: relay ? "relay" : "direct",
    path: `${describe(local)} -> ${describe(remote)}`,
  };
}

/** The state the screen shows, from the peer's own connection state. */
export function stateFromPeer(
  state: RTCPeerConnectionState,
  route: Route,
): LinkState {
  switch (state) {
    case "connected":
      return route === "relay" ? "relay" : "direct";
    case "connecting":
    case "new":
      return "connecting";
    case "disconnected":
      // The browser calls a momentary gap "disconnected" and often recovers; the screen keeps the
      // route it had and says connecting, rather than flashing "offline" for a blip.
      return "connecting";
    case "failed":
    case "closed":
      return "error";
  }
}

/**
 * The resume probe: is this connection still alive?
 *
 * iOS suspends the app and the channel dies without a close frame, so the browser's own state can
 * say "connected" for a moment after the bytes stopped. A PING with a deadline is the only honest
 * answer, and it is cheaper than tearing down a connection that is fine.
 */
export function probe(mux: Mux, timeoutMs = 1500): Promise<boolean> {
  return mux.ping(timeoutMs);
}
