import { Hono } from "hono";
import type { Context } from "hono";
import type { AppVariables } from "../auth/guards";
import type { MiddlewareHandler } from "hono";

/**
 * THE CODE THE DESKTOP PUTS IN ITS QR (`MOBILE-APP` #122).
 *
 * A QR that names only an address asks the phone to type a password on a small keyboard, and a
 * password typed on a phone is the step people abandon. This route hands the desktop a short code
 * that the phone trades for a session of its own: the desktop is already signed in, so the code
 * carries that fact and nothing else, once, for a few minutes.
 *
 * WHERE IT LIVES. The code goes in the link's FRAGMENT (`turno://connect?url=…#code=…`), which is
 * never sent to a server by a browser and is not logged by the proxy in front of one. It is not a
 * session cookie and not the session token: it is a one-time code that the auth plugin keeps, marks
 * used, and expires.
 *
 * WHY A POST AND NOT A GET. A GET is what a browser preloads, a chat app unfurls and a history
 * entry keeps. Issuing a credential is a deliberate act, so it is a POST the page makes when the
 * person asks for the code, and the answer is `no-store`.
 */
export type PairingCode = { token: string; expiresAt: string };

/** How long a code lives. The same number the auth plugin is configured with. */
export const PAIRING_MINUTES = 5;

/**
 * The link the QR carries: the address, and the code in the fragment.
 *
 * The fragment is deliberate — `?code=` would reach the server in the request line and sit in its
 * logs, while `#code=` stays in the app. The address goes in `url` because the phone checks it
 * before switching, so a code that arrives with an address the person does not recognise can be
 * refused with the address on screen.
 */
export function pairingLink(address: string, token: string): string {
  const url = new URL("turno://connect");
  url.searchParams.set("url", address);
  url.hash = `code=${encodeURIComponent(token)}`;
  return url.toString();
}

export function createPairingRoutes(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  auth: {
    api: {
      generateOneTimeToken: (input: {
        headers: Headers;
      }) => Promise<{ token: string }>;
    };
  },
) {
  const routes = new Hono<{ Variables: AppVariables }>();

  /**
   * Issues a code for the signed-in person. `requireUser` is what makes the code mean somebody: the
   * plugin reads the session from these headers, so a request without one is refused before any
   * code exists.
   */
  routes.post(
    "/code",
    requireUser,
    async (context: Context<{ Variables: AppVariables }>) => {
      let token: string;
      try {
        ({ token } = await auth.api.generateOneTimeToken({
          headers: context.req.raw.headers,
        }));
      } catch {
        /*
         * The plugin refuses when there is no session. The guard above already answered 401 for that,
         * so reaching here means the auth side refused for another reason; the honest answer is that
         * no code was issued, not a code that would fail on the phone.
         */
        return context.json(
          { error: "Não foi possível criar o código de pareamento." },
          502,
        );
      }
      const expiresAt = new Date(
        Date.now() + PAIRING_MINUTES * 60 * 1000,
      ).toISOString();
      context.header("cache-control", "no-store");
      return context.json({ token, expiresAt } satisfies PairingCode);
    },
  );

  return routes;
}
