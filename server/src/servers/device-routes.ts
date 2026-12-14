import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { getBunServer } from "hono/bun";
import type { AppVariables } from "../auth/guards";
import { upgradeWebSocket } from "../channels/socket";
import {
  type ComputerDeviceStore,
  DeviceLabelError,
  DeviceLimitError,
} from "./device-store";
import type { PresenceHub } from "./presence";

/**
 * The person's own computers, and their one socket (#389, etapa 1).
 *
 * NOTHING HERE RUNS ANYTHING. This etapa registers a device, lists it, revokes it, and keeps the
 * outbound socket alive with a heartbeat. No tool is executed and no route forwards a request to a
 * Mac: the tunnel is etapa 2. That is what makes this half publishable on its own.
 *
 * THE LIST IS OF USER IDS, AND IT IS APPLIED. `OPENBOT_COMPUTER_DEVICES` names the people allowed
 * to register their Mac, and every route and the socket check it themselves: a person outside it
 * gets the same 404 an unmounted route gives. The first draft carried the list and never read it
 * (review, ponto 1), which is the same as not having it.
 *
 * THE SOCKET IS REFUSED **BEFORE** THE UPGRADE. A page on any website can open a WebSocket here, so
 * the three cheap questions are answered on the plain request: no `Origin` (only a browser sends
 * one), a token, and a token this device may use. A refused one never becomes a socket, which is
 * also where a per-address limit belongs (ponto 9).
 *
 * THE TOKEN IS THE ONLY NAME THE CALLER GIVES. There is no `?device=` any more: the row is found by
 * the hash of the token (ponto 10), so a caller cannot choose which device it is talking about.
 */
export function createComputerDeviceRoutes(
  store: ComputerDeviceStore,
  presence: PresenceHub,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  options: {
    /** The people allowed to use their own Mac. Empty means the feature is off entirely. */
    allowedUserIds: readonly string[];
    /**
     * Whether the directory has removed this person since they registered.
     *
     * The same verdict `requireUser` refuses a request with, asked again on the socket and on the
     * server's own re-check: a session that is still valid and a device row that still exists are
     * not the same thing as a person who still belongs here.
     */
    personRemoved?: (userId: string) => Promise<boolean>;
    now?: () => number;
    /**
     * How long a socket may stay silent before the server ends it.
     *
     * A socket that never says anything is not a computer serving anything, and the first draft kept
     * it online for ever (review, ponto 5).
     */
    silentAfter?: number;
    /** How often the server re-checks the device on its own, revocation included. */
    recheckEvery?: number;
  },
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const now = options.now ?? Date.now;
  const silentAfter = options.silentAfter ?? 90_000;
  const recheckEvery = options.recheckEvery ?? 60_000;
  const allowed = new Set(options.allowedUserIds);

  const failure = (
    context: Parameters<MiddlewareHandler>[0],
    error: unknown,
  ) => {
    if (error instanceof DeviceLimitError)
      return context.json(
        { error: "device_limit", message: error.message },
        409,
      );
    if (error instanceof DeviceLabelError)
      return context.json(
        { error: "device_label", message: error.message },
        400,
      );
    throw error;
  };

  /** The 404 a person outside the list gets, on every route of this feature. */
  const outside = (userId: string) => !allowed.has(userId);

  /** A person the directory no longer has, as `requireUser` would refuse them. */
  const removed = async (userId: string) =>
    options.personRemoved ? await options.personRemoved(userId) : false;

  /** Both refusals in one place: outside the list, or gone from the directory. */
  const denied = async (userId: string) =>
    outside(userId) || (await removed(userId));

  /**
   * Ten registrations a minute per person, and the window is swept, not emptied.
   *
   * Clearing the map freed everybody's limit at once (ponto 12); the sweep only drops the windows
   * that have expired.
   */
  const attempts = new Map<string, number[]>();
  const limited = (userId: string) => {
    const at = now();
    for (const [key, window] of attempts) {
      if (window.every((when) => at - when >= 60_000)) attempts.delete(key);
    }
    const recent = (attempts.get(userId) ?? []).filter(
      (when) => at - when < 60_000,
    );
    recent.push(at);
    attempts.set(userId, recent);
    return recent.length > 10;
  };

  /**
   * The address a socket came from.
   *
   * THE FORWARDED HEADER IS NOT TRUSTED, and `servers/routes.ts:122` reads it for a different
   * reason: that route is answered to a person sitting at the browser, and a forged hop costs them
   * only their own rate limit. Here it costs the limit itself — a client that sends
   * `X-Forwarded-For: 9.9.9.<n>` fifteen times kept fifteen windows, and the limit proved nothing
   * (review, prova C).
   *
   * What is used is the peer the request actually arrived from. Where a proxy terminates the
   * connection, every Mac behind it shares one window — which is why only refusals
   * are counted: a good token is never limited by its neighbours. If a proxy is
   * ever put in front of this, the forwarded hop comes back as a configured trust, not as a guess
   * from the header's presence.
   */
  const peerOf = (context: Parameters<MiddlewareHandler>[0]): string => {
    // A test app has no server under the fetch, so this answers without one.
    try {
      const server = getBunServer(context) as
        | { requestIP?: (request: Request) => { address?: string } | null }
        | undefined;
      return server?.requestIP?.(context.req.raw)?.address ?? "unknown";
    } catch {
      return "unknown";
    }
  };

  /**
   * SOCKET REFUSALS per origin address, and in total, in memory.
   *
   * ONLY REFUSALS ARE COUNTED. In production every Mac arrives from Caddy, so the peer is one
   * address for everybody: a limit on the *attempts* would make ten reconnects by anybody lock the
   * whole customer out (review, ajuste 1). The token is verified first — an indexed lookup — and a
   * device this store recognises is never limited by address, whatever its neighbours did.
   *
   * What is refused is refused before the upgrade anyway, so a refusal costs almost nothing; the
   * per-address window is what keeps one host from hammering, and the global one is a loose
   * backstop for a distributed attempt. Both are generous: a wrong token that reconnects a few times
   * while the app retries must not lose its own window.
   */
  const REFUSALS_PER_ADDRESS = 10;
  const REFUSALS_PER_MINUTE = 120;
  const refusedByAddress = new Map<string, number[]>();
  const refusedTotal: number[] = [];
  const stillRefused = (window: number[], at: number) =>
    window.filter((when) => at - when < 60_000);

  /*
   * EACH WINDOW KEEPS ONLY WHAT ITS LIMIT NEEDS. A window that kept every refusal would grow with a
   * flood and be copied on each one, which makes the limiter the expensive part of being flooded.
   */
  const recordRefusal = (address: string) => {
    const at = now();
    refusedByAddress.set(
      address,
      [...(refusedByAddress.get(address) ?? []), at].slice(
        -REFUSALS_PER_ADDRESS,
      ),
    );
    refusedTotal.push(at);
    if (refusedTotal.length > REFUSALS_PER_MINUTE) refusedTotal.shift();
    if (refusedByAddress.size > 10_000) {
      for (const [key, window] of refusedByAddress) {
        if (stillRefused(window, at).length === 0) refusedByAddress.delete(key);
      }
    }
  };

  /** Whether this address has had too many refusals to be answered before the token is read. */
  const addressRefusedTooOften = (address: string) => {
    const at = now();
    return (
      stillRefused(refusedByAddress.get(address) ?? [], at).length >=
      REFUSALS_PER_ADDRESS
    );
  };

  /**
   * The loose backstop: past this many refusals in a minute, a refused attempt is told 429. Far above
   * what a customer's retrying app produces, far below a script.
   */
  const refusingTooMuch = () =>
    stillRefused(refusedTotal, now()).length >= REFUSALS_PER_MINUTE;

  /**
   * A refusal answered without reading a token: a browser, or no token at all.
   *
   * Counted like the others, because it is the same hammering; the token path counts its own,
   * where the answer can still be 401 or 429.
   */
  const refuse = (
    context: { json: (body: unknown, status: number) => Response },
    address: string,
    body: Record<string, unknown>,
    status: number,
  ) => {
    recordRefusal(address);
    return context.json(body, status);
  };

  const withPresence = (device: { id: string }): { online: boolean } => ({
    online: presence.online(device.id),
  });

  routes.post("/", requireUser, async (context) => {
    const { id: userId } = context.var.actor;
    if (await denied(userId))
      return context.json({ error: "device_not_found" }, 404);
    if (limited(userId))
      return context.json(
        { error: "too_many_attempts", message: "Try again later." },
        429,
      );
    const body = (await context.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    try {
      const { device, token, replaced } = await store.register(userId, {
        label: body?.label,
        platform: body?.platform,
      });
      /*
       * A replaced registration ends the socket the old token had: the Mac it belonged to is not
       * connected to anything any more, and a revocation it only learns from its next heartbeat is
       * a folder access that keeps working for another minute (review, prova G).
       */
      for (const id of replaced) {
        const connection = presence.connectionOf(id);
        connection?.close(4401, "replaced");
        if (connection) presence.leave(connection);
      }
      // The token appears in this answer and nowhere else, ever.
      return context.json(
        { device: { ...device, ...withPresence(device) }, token },
        201,
      );
    } catch (error) {
      return failure(context, error);
    }
  });

  routes.get("/", requireUser, async (context) => {
    const { id: userId } = context.var.actor;
    if (await denied(userId))
      return context.json({ error: "device_not_found" }, 404);
    const devices = await store.list(userId);
    return context.json({
      devices: devices.map((device) => ({
        ...device,
        ...withPresence(device),
      })),
    });
  });

  /*
   * Revoking closes the socket it has open (ponto 5). A revocation the Mac only learns from its next
   * heartbeat is a folder access that keeps working for another minute, and the person who pressed
   * it is looking at the screen.
   */
  routes.delete("/:id", requireUser, async (context) => {
    const { id: userId } = context.var.actor;
    if (await denied(userId))
      return context.json({ error: "device_not_found" }, 404);
    /*
     * The id is validated where it is used: `store.revoke` answers "nothing" for a string that is
     * not a uuid, without asking Postgres (ponto 8), and this route answers that as the 404 an
     * unknown id gets. Validating here too would be the same check twice and would stop a store
     * that knows better from answering.
     */
    const id = context.req.param("id");
    const { revoked } = await store.revoke(userId, id);
    if (!revoked) return context.json({ error: "device_not_found" }, 404);
    /*
     * Closed whether or not this process is holding the socket: `connectionOf` is presence, and the
     * Mac may be connected to another instance. A revocation the app learns about only from its next
     * heartbeat is a folder access that keeps working for another minute.
     */
    const connection = presence.connectionOf(id);
    connection?.close(4401, "revoked");
    // Forgotten here as well: the socket's own `onClose` may take a moment, and a device that was
    // just revoked is not online any more the instant the answer is sent.
    if (connection) presence.leave(connection);
    return context.body(null, 204);
  });

  /* ---------- the device's own socket, outbound ---------- */

  /*
   * THE MAC HAS NO COOKIE. This is the one route of the feature that `requireUser` must not guard:
   * the app holds the device token and nothing else, so the identity here is that token. Everything
   * a person may do, the device has to be allowed to do through it, is asked here.
   *
   * A MIDDLEWARE, NOT `onOpen`. `onOpen: ws.close(...)` refuses after the upgrade, which is still a
   * socket opening — the review measured it (prova B). These checks answer on the plain request and
   * the refused one never becomes a WebSocket at all.
   */
  routes.get(
    "/socket",
    async (context, next) => {
      const address = peerOf(context);
      /*
       * THE TOKEN IS ALWAYS READ, AND THAT IS THE POINT. Both windows count refusals, so neither can
       * answer a device with a good token: in production every Mac arrives from Caddy, one address
       * for the whole world, and a check in front would let anybody's ten bad reconnects lock
       * everybody out (review, ajuste 1). What the windows decide is what a REFUSED attempt is told
       * — 429 instead of another 401 — and the per-address one stops the lookup once an address is
       * clearly hammering.
       */
      const overLimit = () =>
        addressRefusedTooOften(address) || refusingTooMuch();

      if (context.req.header("origin") !== undefined)
        return refuse(context, address, { error: "browser" }, 403);
      const header = context.req.header("authorization") ?? "";
      const presented = header.startsWith("Bearer ")
        ? header.slice("Bearer ".length).trim()
        : "";
      if (!presented)
        return refuse(context, address, { error: "unauthorized" }, 401);
      const verified = await store.heartbeat(presented).catch(() => null);
      if (!verified?.ok || (await denied(verified.userId))) {
        recordRefusal(address);
        if (overLimit())
          return context.json({ error: "too_many_attempts" }, 429);
        return context.json({ error: "unauthorized" }, 401);
      }
      // The verified device, for the socket's own handlers: read once, not again on connect.
      context.set("device", verified);
      await next();
    },
    upgradeWebSocket((context) => {
      const verified = context.get("device") as
        | { ok: true; device: { id: string }; userId: string }
        | undefined;
      const presented = (context.req.header("authorization") ?? "")
        .slice("Bearer ".length)
        .trim();

      /** A socket that closed before it finished being set up must not be filed as online. */
      let closed = false;
      let connection: {
        deviceId: string;
        userId: string;
        close: (code: number, reason: string) => void;
      } | null = null;
      let lastHeard = now();
      let lastChecked = 0;
      let timer: ReturnType<typeof setInterval> | undefined;

      const stop = () => {
        if (timer) clearInterval(timer);
        timer = undefined;
      };

      /**
       * Close the socket and forget it.
       *
       * Both halves: a socket that is closed but still filed as online is the "ghost" the review
       * found (ponto 3), and `onClose` may arrive a moment later than this does.
       */
      const end = (ws: { close: (code: number, reason: string) => void }) => {
        closed = true;
        stop();
        if (connection) {
          presence.leave(connection);
          connection = null;
        }
        ws.close(4401, "unauthorized");
      };

      return {
        onOpen: (_event, ws) => {
          if (closed || !verified) {
            ws.close(4401, "unauthorized");
            return;
          }
          connection = {
            deviceId: verified.device.id,
            userId: verified.userId,
            close: (code, reason) => ws.close(code, reason),
          };
          presence.join(connection);
          ws.send(JSON.stringify({ type: "hello", device: verified.device }));
          /*
           * The server's own clock (ponto 5): silent for too long ends the socket, and the device is
           * re-checked without being asked, so a revocation reaches an idle Mac too.
           */
          timer = setInterval(
            () => {
              const at = now();
              if (at - lastHeard >= silentAfter) {
                end(ws);
                return;
              }
              if (at - lastChecked < recheckEvery) return;
              lastChecked = at;
              void (async () => {
                const live = await store.live(presented).catch(() => null);
                if (!live) {
                  end(ws);
                  return;
                }
                if (connection && (await denied(connection.userId))) end(ws);
              })();
            },
            Math.min(recheckEvery, 15_000),
          );
        },
        onMessage: (event, ws) => {
          const text =
            typeof event.data === "string"
              ? event.data
              : new TextDecoder().decode(event.data as ArrayBuffer);
          // A message is a heartbeat and nothing else: a JSON document has no business here.
          if (text.length > 1_024) {
            ws.close(1009, "too_large");
            return;
          }
          let message: Record<string, unknown>;
          try {
            message = JSON.parse(text) as Record<string, unknown>;
          } catch {
            ws.close(1003, "invalid_message");
            return;
          }
          if (message.type !== "heartbeat") return;
          // One heartbeat every ten seconds at most; the rest are ignored, not buffered.
          if (now() - lastHeard < 10_000) return;
          lastHeard = now();
          void (async () => {
            const answer = await store.heartbeat(presented).catch(() => null);
            if (!answer?.ok) {
              end(ws);
              return;
            }
            // The same two questions as the upgrade, on every beat (ponto 8).
            if (await denied(answer.userId)) {
              end(ws);
              return;
            }
            ws.send(JSON.stringify({ type: "alive", at: now() }));
          })();
        },
        onClose: () => {
          closed = true;
          stop();
          // By identity: a replaced socket closing must not take the current one down (ponto 4).
          if (connection) presence.leave(connection);
        },
        onError: () => {
          closed = true;
          stop();
          if (connection) presence.leave(connection);
        },
      };
    }),
  );

  return routes;
}
