import { Hono } from "hono";
import { surfaceOf } from "./remote/surface";
import { callerOf } from "./request-trust";

/** The Bun server this request arrived on, which `http-server.ts` passes to `app.fetch` as env. */
type PeerEnvironment = {
  server?: {
    requestIP?: (request: Request) => { address: string } | null;
  };
};

/** Headers a reverse proxy adds when it forwards someone else's request. A proxy on the same host
 * connects from loopback, so its presence means the caller is not the machine itself. */
const FORWARDING_HEADERS = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-real-ip",
];

function loopback(address: string) {
  const plain = address.replace(/^::ffff:/i, "");
  return plain === "::1" || /^127(?:\.\d{1,3}){3}$/.test(plain);
}

/**
 * Build identity only; never infer the candidate from the still-accepted installation sidecar.
 *
 * Answered only to a caller on the server's own machine: the TCP peer, not any header, must be a
 * loopback address, and the request must not have been forwarded. Every check that reads this asks
 * from there: Desktop's native server on 127.0.0.1, the host updater on 127.0.0.1, and the image and
 * Kubernetes updaters from inside the server's container. Anyone else gets a 404, so the exact
 * version, commit and a private fork's repository name are not handed to whoever can reach the port.
 */
export function createReleaseStatusRoutes(
  env: NodeJS.ProcessEnv = process.env,
) {
  const identity = {
    version: env.OPENBOT_BUILD_VERSION,
    commit: env.OPENBOT_BUILD_COMMIT,
    distributionId: env.OPENBOT_BUILD_DISTRIBUTION_ID,
    repository: env.OPENBOT_BUILD_REPOSITORY,
    channel: env.OPENBOT_BUILD_CHANNEL,
  };
  /**
   * The contract this build of the server speaks for the desktop VM (#491 M3).
   *
   * The app no longer demands the same commit: a VM whose server is one build ahead or behind can
   * still speak the same API. The number changes only when the desktop/VM boundary changes; the
   * app names the range it supports and refuses anything outside it.
   */
  const apiCompat = 1;
  const valid =
    Object.values(identity).every(
      (value) =>
        typeof value === "string" &&
        value.trim() !== "" &&
        value.trim() === value &&
        ![...value].some((character) => character.charCodeAt(0) < 32),
    ) &&
    /^[0-9a-f]{40}$/.test(identity.commit ?? "") &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(identity.repository ?? "");
  const app = new Hono<{ Bindings: PeerEnvironment }>();
  app.get("/release", (context) => {
    // `http-server.ts` hands the app a COPY of the request (the surface mark), and `requestIP` knows
    // only the one it accepted: asked about the copy it answers null, and the app on this machine
    // was told 404. The address it read before copying comes in the bindings.
    const peer =
      callerOf(context)?.address ??
      context.env?.server?.requestIP?.(context.req.raw)?.address;
    if (
      surfaceOf(context) === "remote" ||
      !peer ||
      !loopback(peer) ||
      FORWARDING_HEADERS.some((name) => context.req.header(name) !== undefined)
    )
      return context.notFound();
    context.header("Cache-Control", "no-store");
    return valid
      ? context.json({ ...identity, apiCompat })
      : context.json({ error: "Build release identity is unavailable" }, 503);
  });
  return app;
}
