import { createHash } from "node:crypto";
import { mintSignalingToken } from "@openbot/shared/signaling-token";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables, AuthenticatedAccount } from "../auth/guards";
import type { InstallConfig } from "../config";
import {
  currentInstallToken,
  INSTALL_HEADER,
  matchingInstallToken,
} from "../install-token";
import { surfaceOf } from "../remote/surface";
import type { ComputerDeviceStore } from "../servers/device-store";

/**
 * The account's door to the signaling central (#302).
 *
 * The central is a separate service; it must not keep a second sign-in. This route is behind the
 * same sign-in every other app route already uses (the Better Auth cookie, or the OAuth bearer a
 * desktop/mobile app holds) and mints a short-lived, signed token for it. The central verifies the
 * signature and reads the account id; it never sees a password, a session cookie or the app's
 * refresh token.
 *
 * The route is mounted only where a signaling URL is configured. Without one there is no central,
 * and the app must keep its remote feature off.
 */
export function createConnectRoutes(options: {
  /**
   * The phone's door accepts a valid session with or without a workspace role (#302, brief 2). The
   * computer's door keeps the account check and its own installation/device credential.
   */
  requireAccount: MiddlewareHandler<{ Variables: AppVariables }>;
  secret: string;
  signalingUrl: string;
  /**
   * Where the account server reaches the central over HTTP, for the computer list.
   *
   * The phone talks only to this server: the central's `/v1/computers` needs a bearer, and a page
   * that held one would be holding a second credential. The server mints a 120 s phone token,
   * asks the central, and relays the answer. Injected by tests; the global `fetch` otherwise.
   */
  centralFetch?: typeof fetch;
  /** The person's own computers, to bind a computer token to a real device. */
  computerDevices?: Pick<ComputerDeviceStore, "heartbeat">;
  /**
   * A personal installation is the computer itself: there is no device list to read (#302). The
   * installation secret is the credential, and only the local surface and its owner may present it.
   */
  personal?: {
    ownerId: string;
    install?: InstallConfig;
  };
}) {
  const routes = new Hono<{ Variables: AppVariables }>();

  /*
   * THE ACCOUNT SERVER'S DOOR, NEVER THE COMPUTER'S (#302). 3002 is the remote surface: a phone
   * already inside it has a proved channel and asks the computer, not the account server, for
   * anything else. Minting a signaling token there would be a second way in, so these two routes
   * refuse the remote surface outright.
   */
  routes.use("/*", async (context, next) => {
    if (surfaceOf(context) === "remote")
      return context.json(
        {
          error: "This can only be done on the account server.",
          code: "local_only",
        },
        403,
      );
    await next();
  });

  /** The account this request belongs to: the role-less one, or the actor the guard also set. */
  const accountOf = (
    context: Context<{ Variables: AppVariables }>,
  ): AuthenticatedAccount | undefined =>
    context.var.account ??
    (context.var.actor
      ? {
          id: context.var.actor.id,
          email: context.var.actor.email,
          name: context.var.actor.name,
          image: context.var.actor.image,
          role: context.var.actor.role,
        }
      : undefined);

  /*
   * NO SECOND FACTOR HERE (28/11, CEO). The account's 2FA is optional, including for the phone; the
   * second factor of a new phone is the approval on the computer, which is local by construction.
   * The factor, when the person turns it on, protects the account in Settings — it is not a gate on
   * the signaling room.
   */

  /**
   * The account's computers, for the phone, through this server.
   *
   * The central owns the registry (the Mac publishes its key there) and authenticates with the
   * short-lived token, never the page's cookie. So the page asks here, same origin, and the server
   * mints a token bound to this account and this phone, asks the central and relays the answer. A
   * computer of another account is not in the list the central returns: the list is built from the
   * token's account id, not from anything the page sends.
   */
  routes.get("/computers", options.requireAccount, async (context) => {
    const account = accountOf(context);
    if (!account)
      return context.json({ error: "Authentication required." }, 401);
    const deviceId = context.req.query("deviceId")?.trim() ?? "";
    if (!deviceId || deviceId.length > 200 || /[\s:]/.test(deviceId))
      return context.json(
        {
          error: "The phone's device id is invalid.",
          code: "device_invalid",
        },
        422,
      );
    const minted = mintSignalingToken({
      accountId: account.id,
      name: account.name ?? account.email,
      ...(account.role ? { accountRole: account.role } : {}),
      role: "phone",
      deviceId,
      secret: options.secret,
    });
    const central = options.centralFetch ?? fetch;
    let response: Response;
    try {
      response = await central(
        `${centralBase(options.signalingUrl)}/v1/computers`,
        {
          headers: {
            authorization: `Bearer ${minted.token}`,
            accept: "application/json",
          },
        },
      );
    } catch {
      context.header("cache-control", "no-store");
      return context.json(
        {
          error: "The signaling service is not answering.",
          code: "central_unavailable",
        },
        502,
      );
    }
    context.header("cache-control", "no-store");
    // The central's status and body are relayed as they are: a 401 from an expired token, a 403 or
    // a 500 must reach the screen with the code the central chose, not be flattened into a 200.
    const body = await response.text();
    return new Response(body, {
      status: response.status,
      headers: {
        "content-type":
          response.headers.get("content-type") ?? "application/json",
        "cache-control": "no-store",
      },
    });
  });

  routes.post("/signaling-token", options.requireAccount, async (context) => {
    const actor = accountOf(context);
    if (!actor) return context.json({ error: "Authentication required." }, 401);
    const body = (await context.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    const role = body?.role;
    if (role === "phone") {
      const deviceId = body?.deviceId;
      if (
        typeof deviceId !== "string" ||
        !deviceId.trim() ||
        deviceId.length > 200 ||
        /[\s:]/.test(deviceId)
      )
        return context.json(
          {
            error: "The phone's device id is invalid.",
            code: "device_invalid",
          },
          422,
        );
      const minted = mintSignalingToken({
        accountId: actor.id,
        name: actor.name ?? actor.email,
        ...(actor.role ? { accountRole: actor.role } : {}),
        role: "phone",
        deviceId: deviceId.trim(),
        secret: options.secret,
      });
      context.header("cache-control", "no-store");
      return context.json({
        token: minted.token,
        expiresAt: minted.expiresAt,
        signalingUrl: options.signalingUrl,
      });
    }
    if (role === "computer") {
      let computerId: string;
      if (options.personal) {
        /*
         * PERSONAL: the computer is the installation. The phone's channel must never mint here,
         * and the installation secret is the only credential — never a #389 device list, which
         * this edition does not have. The owner check keeps a session that is not this machine's
         * person out even if it somehow holds the secret; the secret itself is compared in
         * constant time by `matchingInstallToken`.
         */
        if (surfaceOf(context) === "remote")
          return context.json(
            {
              error: "This can only be done on the computer.",
              code: "local_only",
            },
            403,
          );
        if (actor.id !== options.personal.ownerId)
          return context.json(
            {
              error: "This computer does not belong to this person.",
              code: "computer_refused",
            },
            403,
          );
        const matched = matchingInstallToken(
          options.personal.install,
          context.req.header(INSTALL_HEADER),
        );
        /*
         * THE NAME IS THE CURRENT INSTALLATION, NOT THE SECRET THAT ANSWERED. During a rotation the
         * current and the staged token are both accepted; hashing the one the caller presented
         * would make the same Mac appear as two computers until the exchange is confirmed. The id
         * changes once, when the rotation is confirmed and the staged token becomes current.
         */
        const current = currentInstallToken(options.personal.install);
        if (!matched || !current)
          return context.json(
            {
              error: "The installation secret is required for this computer.",
              code: "computer_required",
            },
            403,
          );
        computerId = personalComputerId(current);
      } else {
        const computerToken = context.req
          .header("x-turno-computer-token")
          ?.trim();
        if (!computerToken || !options.computerDevices)
          return context.json(
            {
              error: "A computer credential is required.",
              code: "computer_required",
            },
            403,
          );
        const live = await options.computerDevices.heartbeat(computerToken);
        if (!live.ok || live.userId !== actor.id)
          return context.json(
            {
              error: "This computer is not registered to you.",
              code: "computer_refused",
            },
            403,
          );
        computerId = live.device.id;
      }
      const minted = mintSignalingToken({
        accountId: actor.id,
        name: actor.name ?? actor.email,
        ...(actor.role ? { accountRole: actor.role } : {}),
        role: "computer",
        computerId,
        secret: options.secret,
      });
      context.header("cache-control", "no-store");
      return context.json({
        token: minted.token,
        expiresAt: minted.expiresAt,
        signalingUrl: options.signalingUrl,
      });
    }
    return context.json(
      { error: "Name the signaling role.", code: "role_required" },
      400,
    );
  });

  return routes;
}

/**
 * The central's HTTP origin, from the WebSocket address the account server already has.
 *
 * `wss://signal.example.com/v1/signal` becomes `https://signal.example.com`: the computers route is
 * at the origin's `/v1/computers`, not under the socket's path.
 */
export function centralBase(signalingUrl: string): string {
  const url = new URL(signalingUrl);
  return `${url.protocol === "wss:" ? "https:" : "http:"}//${url.host}`;
}

/**
 * The computer the personal installation is, named after the credential that identifies it.
 *
 * The server has no other stable installation id: the private Composio identity is deliberately not
 * shipped into its environment, and `DEPLOYMENT_ID` names a tenant, not one machine. The
 * installation secret does identify it, so its hash is the room's label. Always the CURRENT token:
 * both secrets accepted during a rotation name one computer, and a confirmed rotation mints one new
 * label, which the phone sees as a new computer with the same pinned key.
 */
export function personalComputerId(installToken: string): string {
  const digest = createHash("sha256")
    .update(`turno-personal-computer-v1\0${installToken}`)
    .digest("hex");
  return `personal-${digest.slice(0, 32)}`;
}
