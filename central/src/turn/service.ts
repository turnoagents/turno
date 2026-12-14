import { createHash, timingSafeEqual } from "node:crypto";
import {
  ingestCoturnLine,
  issueTurnCredential,
  type TurnUsageStore,
  turnAllowance,
} from "./usage";

/**
 * The central's TURN endpoints (#302).
 *
 * `POST /v1/turn/credentials` is the only way the phone gets a relay credential. It calls the
 * quota check first; a device at 50 GB for the UTC day gets 429 with a message the app shows, and
 * no credential. The direct path is untouched: the phone keeps trying `direct`.
 *
 * The authentication callback is injected. In the finished central it is the same account/device
 * session as the signaling socket; this module does not invent a second identity.
 */

export type TurnAuthenticator = (
  request: Request,
) => Promise<{ deviceId: string } | null>;

function sameSecret(left: string, right: string): boolean {
  const a = createHash("sha256").update(left).digest();
  const b = createHash("sha256").update(right).digest();
  return timingSafeEqual(a, b);
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

export function createTurnService(options: {
  store: TurnUsageStore;
  /** Absent means the installation has no TURN; STUN still comes from the signaling hello. */
  turnSecret?: string;
  collectorSecret: string;
  authenticate: TurnAuthenticator;
  now?: () => number;
  urls?: string[];
}) {
  const now = options.now ?? Date.now;

  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health")
      return json({ ok: true });

    if (request.method === "POST" && url.pathname === "/v1/turn/credentials") {
      if (!options.turnSecret)
        return json(
          {
            error: "TURN is not configured on this central.",
            code: "turn_unavailable",
          },
          503,
        );
      let actor: { deviceId: string } | null = null;
      try {
        actor = await options.authenticate(request);
      } catch {
        actor = null;
      }
      if (!actor)
        return json({ error: "Unauthorized.", code: "unauthorized" }, 401);
      const result = issueTurnCredential({
        store: options.store,
        secret: options.turnSecret,
        deviceId: actor.deviceId,
        now: now(),
        ...(options.urls ? { urls: options.urls } : {}),
      });
      return result.ok ? json(result.value) : json(result, result.status);
    }

    if (request.method === "GET" && url.pathname === "/v1/turn/usage") {
      let actor: { deviceId: string } | null = null;
      try {
        actor = await options.authenticate(request);
      } catch {
        actor = null;
      }
      if (!actor)
        return json({ error: "Unauthorized.", code: "unauthorized" }, 401);
      return json(turnAllowance(options.store, actor.deviceId, now()));
    }

    if (request.method === "POST" && url.pathname === "/internal/turn/usage") {
      if (!options.collectorSecret)
        return json(
          {
            error: "The collector is not configured.",
            code: "collector_disabled",
          },
          503,
        );
      const given = request.headers.get("x-turn-collector-secret") ?? "";
      if (!sameSecret(given, options.collectorSecret))
        return json({ error: "Unauthorized.", code: "unauthorized" }, 401);
      const declared = Number(request.headers.get("content-length") ?? "0");
      if (Number.isFinite(declared) && declared > 2 * 1024 * 1024)
        return json(
          { error: "The log batch is too large.", code: "too_large" },
          413,
        );
      let lines: string[] = [];
      const type = request.headers.get("content-type")?.toLowerCase() ?? "";
      if (type.startsWith("application/json")) {
        const body = (await request.json().catch(() => null)) as {
          lines?: unknown;
        } | null;
        if (!body || !Array.isArray(body.lines))
          return json(
            { error: "Send a lines array.", code: "invalid_body" },
            400,
          );
        lines = body.lines.filter(
          (line): line is string => typeof line === "string",
        );
      } else {
        const text = await request.text();
        lines = text.split("\n");
      }
      let ingested = 0;
      let duplicates = 0;
      let ignored = 0;
      for (const line of lines) {
        const result = ingestCoturnLine(options.store, line, now());
        if (!result.ok) ignored++;
        else if (result.duplicate) duplicates++;
        else ingested++;
      }
      return json({ lines: lines.length, ingested, duplicates, ignored });
    }

    return json({ error: "Not found.", code: "not_found" }, 404);
  };
}
