import {
  readSignalingToken,
  type SignalingIdentity,
  signalingTokenFrom,
} from "../../shared/signaling-token";

/**
 * The central's account check (#302).
 *
 * The account server mints a short-lived token behind its real sign-in; the central only verifies
 * the signature and the expiry. There is no central session table, no static bearer and no
 * placeholder: a request without a valid token is 401 before a room or a code is touched.
 */
export function authenticateHttp(
  request: Request,
  secret: string,
  now: number = Date.now(),
): SignalingIdentity | null {
  const token = signalingTokenFrom(request, new URL(request.url));
  return token ? readSignalingToken(token, secret, now) : null;
}

export function authenticateUpgrade(
  request: Request,
  secret: string,
  now: number = Date.now(),
): SignalingIdentity | null {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/signal") return null;
  const token = signalingTokenFrom(request, url);
  return token ? readSignalingToken(token, secret, now) : null;
}
