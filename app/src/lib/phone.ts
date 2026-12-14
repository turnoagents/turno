/**
 * WHAT THE PHONE SCREEN SAYS, decided from the desktop's answer (`MOBILE-CONTROL` #124,
 * `MOBILE-APP` #122). Kept apart from the drawing so the cases can be tested without a desktop app:
 * the page has four states and one rule that matters — the QR exists only when there is an address,
 * and the address is never invented when Tailscale cannot supply one.
 */
export type PhoneConnection = {
  installed: boolean;
  address: string | null;
  port: number;
  served: boolean;
  /** The port a new listener should take: the first one nothing else serves, from 8444 up. */
  listenPort: number;
  state: "ready" | "needs-serve" | "offline" | "not-installed";
};

/**
 * The code the phone scans: Turno's own scheme, the address, and — when the desktop has just asked
 * for one — a one-time pairing code (`MOBILE-APP` #122).
 *
 * THE CODE GOES IN THE FRAGMENT. `?code=` would reach the server in the request line and stay in its
 * logs; `#code=` is read by the app and sent nowhere. It is single-use and lives minutes, so a
 * screenshot that outlives its moment stops working.
 */
export function connectLink(
  answer: Pick<PhoneConnection, "address">,
  code?: string | null,
): string | null {
  if (!answer.address) return null;
  const base = `turno://connect?url=${encodeURIComponent(answer.address)}`;
  return code ? `${base}#code=${encodeURIComponent(code)}` : base;
}

/**
 * The one command that publishes Turno inside the tailnet, on the port the desktop found free.
 *
 * THE PORT IS NOT OURS TO PICK. `tailscale serve` refuses a port that is already serving ("want to
 * serve https, but port 8443 is already serving http"), and offering to replace the listener would
 * displace whatever the person already had. `listenPort` is the first port nothing holds, from 8444
 * up — 8443 is skipped because it is Tailscale's own favourite and usually taken on a machine that
 * serves anything at all.
 */
export function serveCommand(port: number, listenPort: number): string {
  return `tailscale serve --bg --https=${listenPort} http://127.0.0.1:${port}`;
}

/** How to stop publishing it, so the page never leaves the person without the way back. */
export function stopCommand(listenPort: number): string {
  return `tailscale serve --https=${listenPort} off`;
}
