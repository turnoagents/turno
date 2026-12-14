import type { Context, MiddlewareHandler } from "hono";

/**
 * How long each `/api` request took, for the tab-switch work (#402).
 *
 * TWO OUTPUTS, ONE DECISION. A response carries `Server-Timing` with the measured time, which a
 * browser's network panel shows without any tooling, and — when the deployment asked for it — a
 * JSON line on the server log with the normalised route, the status and the duration. Neither ever
 * carries the body, the query string or a header: a route is a shape, not a request.
 *
 * THE ROUTE IS NORMALISED, because a raw path is a different key per id: `/api/agents/bot_abc` and
 * `/api/agents/bot_def` are one route, and only then do the numbers add up to something a person can
 * act on. A UUID, a long hex id, a channel id and a number all become `:id`.
 *
 * IT IS OFF BY DEFAULT AND CHEAP WHEN OFF. Measuring is one clock read at each end of the request;
 * the log line and the header are only written when `OPENBOT_API_TIMING` is on, so an installation
 * that never asked pays nothing but the two reads.
 */

/** Whether this deployment asked for the timing log, read once at boot. */
export function apiTimingEnabled(
  environment: Record<string, string | undefined> = process.env,
): boolean {
  const value = (environment.OPENBOT_API_TIMING ?? environment.API_TIMING ?? "")
    .trim()
    .toLowerCase();
  return value === "1" || value === "true" || value === "on" || value === "yes";
}

/**
 * The route a path belongs to: ids and numbers replaced by `:id`.
 *
 * Exported because the log line and any later test ask the same question, and two answers to "what
 * route is this" would make the numbers disagree with each other.
 */
export function normaliseRoute(path: string): string {
  const withoutSlash = path.replace(/\/+$/, "") || "/";
  return withoutSlash
    .split("/")
    .map((segment) => {
      if (!segment) return segment;
      // A UUID, a long opaque id, or anything that is only digits is an id, not a name.
      if (
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          segment,
        )
      )
        return ":id";
      if (/^\d+$/.test(segment)) return ":id";
      if (/^[0-9a-f]{16,}$/i.test(segment)) return ":id";
      // Channel, agent and thread ids carry a prefix and a suffix; the prefix is the noun.
      const prefixed = /^([a-z]+)_[A-Za-z0-9_-]+$/.exec(segment);
      if (prefixed) return `${prefixed[1]}_:id`;
      // A slug that is a long opaque token (base64url, 20+ chars with digits and no vowel pattern).
      if (
        segment.length >= 20 &&
        /^[A-Za-z0-9_-]+$/.test(segment) &&
        /\d/.test(segment)
      )
        return ":id";
      return segment;
    })
    .join("/");
}

/** One request's timing, as the log line carries it. */
export type ApiTiming = {
  route: string;
  method: string;
  status: number;
  ms: number;
};

/** The line, in the shape this deployment's other structured logs use. */
export function apiTimingLine(timing: ApiTiming): string {
  return JSON.stringify({
    type: "api-timing",
    route: timing.route,
    method: timing.method,
    status: timing.status,
    ms: timing.ms,
    timestamp: new Date().toISOString(),
  });
}

/**
 * The middleware. `now` and `write` are dependencies so a test can pin the clock and read the line
 * without a console.
 */
export function createApiTiming(input: {
  enabled: boolean;
  now?: () => number;
  write?: (line: string) => void;
}): MiddlewareHandler {
  const now = input.now ?? (() => performance.now());
  const write = input.write ?? ((line: string) => console.log(line));
  return async (context: Context, next) => {
    const started = now();
    try {
      await next();
    } finally {
      const ms = Math.max(0, Math.round(now() - started));
      const path = new URL(context.req.url).pathname;
      const route = normaliseRoute(path);
      const status = context.res?.status ?? 500;
      const header = `app;dur=${ms}`;
      const existing = context.res?.headers.get("server-timing");
      if (context.res) {
        context.res.headers.set(
          "server-timing",
          existing ? `${existing}, ${header}` : header,
        );
      }
      if (input.enabled)
        write(
          apiTimingLine({
            route,
            method: context.req.method,
            status,
            ms,
          }),
        );
    }
  };
}
