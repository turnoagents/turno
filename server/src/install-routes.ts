import { timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import { Hono } from "hono";
import { setCookie } from "hono/cookie";
import type { InstallConfig } from "./config";
import {
  cancelInstallToken,
  confirmInstallToken,
  consumeEntryCodeIn,
  currentInstallToken,
  INSTALL_COOKIE,
  INSTALL_HEADER,
  INSTALL_SETUP_REFUSAL,
  INSTALL_TOKEN_MIN_BYTES,
  issueEntryCode,
  pendingInstallToken,
  stageInstallToken,
} from "./install-token";
import { callerOf } from "./request-trust";

/**
 * The app's door into its own single-user Turno (#425).
 *
 * `POST /entry-code` is the only place the install token is accepted: the app's native side holds
 * it and asks for a 60-second, one-use code. The window then follows `/enter?code=…&to=…`, which
 * spends the code, sets an HttpOnly cookie and sends the window on to a path on this origin. The
 * token never appears in a URL, a page, a log or a response. `/rotate` is the one exception: it
 * answers the new token to the caller that just proved it held the current one.
 *
 * THE LIMITS COUNT FAILURES, PER ROUTE, AND NEVER A VALID CREDENTIAL. On the Mac every request
 * arrives from the engine's gateway, so a lockout shared by address would be a lockout shared with
 * the Bot's own shell: thirty-one guesses at `/enter` must not stop the app's correct secret from
 * getting a code. A correct header or a valid code is answered before any counter is touched.
 *
 * THE ROUTES ARE MOUNTED ONLY WHEN A SECRET IS CONFIGURED. An old server has no door and the app
 * falls back to opening the page directly; a new server with a missing or short file has the doors
 * and refuses, which is the "open or update the app" case.
 */
export function createInstallRoutes(config: InstallConfig): Hono {
  const routes = new Hono();
  const failures = new Map<string, number[]>();

  const failed = (key: string, maximum: number): boolean => {
    const now = Date.now();
    const recent = (failures.get(key) ?? []).filter((at) => now - at < 60_000);
    recent.push(now);
    failures.set(key, recent);
    if (failures.size > 2_000) {
      for (const [address, window] of failures) {
        if (window.every((at) => now - at >= 60_000)) failures.delete(address);
      }
    }
    return recent.length > maximum;
  };

  const noStore = (context: Context) => {
    context.header("Cache-Control", "no-store");
    context.header("Referrer-Policy", "no-referrer");
  };

  const offeredMatches = (context: Context, token: string): boolean => {
    const offered = context.req.header(INSTALL_HEADER)?.trim();
    if (!offered) return false;
    const a = Buffer.from(offered, "utf8");
    const b = Buffer.from(token, "utf8");
    // Length is not a secret; the comparison itself is constant time for equal lengths.
    return a.length === b.length && timingSafeEqual(a, b);
  };

  routes.post("/entry-code", async (context) => {
    noStore(context);
    const token = currentInstallToken(config);
    if (!token) return context.json({ error: INSTALL_SETUP_REFUSAL }, 403);
    /*
     * The correct secret is answered before the counter: a person opening the app must never be
     * locked out by somebody else's guesses at the same gateway address.
     */
    const pending = pendingInstallToken(config);
    const matched = [token, pending].find(
      (candidate) => candidate && offeredMatches(context, candidate),
    );
    if (matched) {
      const issued = issueEntryCode(matched);
      return context.json(issued, 200, {
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      });
    }
    if (failed(`entry:${callerOf(context)?.address ?? "unknown"}`, 10))
      return context.json({ error: "Try again in a minute." }, 429);
    return context.json({ error: INSTALL_SETUP_REFUSAL }, 403);
  });

  routes.get("/enter", (context) => {
    noStore(context);
    const code = context.req.query("code") ?? "";
    const spent = consumeEntryCodeIn(config, code);
    if (!spent) {
      /*
       * A bad code lands on the app, not on a second error page: the app's first request meets
       * the same refusal and shows "open or update the app", with the one link that helps. The
       * counter is this route's own, and it only sees failures.
       */
      failed(`enter:${callerOf(context)?.address ?? "unknown"}`, 30);
      return context.redirect("/", 303);
    }

    setCookie(context, INSTALL_COOKIE, spent.session, {
      httpOnly: true,
      sameSite: "Strict",
      path: "/",
      maxAge: Math.max(
        1,
        Math.floor((spent.expiresAt.getTime() - Date.now()) / 1000),
      ),
      secure: new URL(context.req.url).protocol === "https:",
    });
    /*
     * #629: the page's silent renewal asks for JSON, so the cookie arrives on a 200 it can read and
     * no WebView has to decide whether a Set-Cookie on a 303 reached its jar. A navigation (the
     * app's own startup, a browser following the link) keeps the redirect.
     */
    if (context.req.header("accept")?.includes("application/json")) {
      const response = context.json({ ok: true }, 200);
      response.headers.set("Cache-Control", "no-store");
      response.headers.set("Referrer-Policy", "no-referrer");
      return response;
    }
    const response = context.redirect(
      safeDestination(context.req.query("to")),
      303,
    );
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  });

  /*
   * ROTATION IS TWO STEPS BECAUSE TWO PLACES HAVE TO AGREE. Staging writes the new secret beside
   * the old one and both are accepted; the app stores the new one in its vault and then confirms,
   * which makes it the only one. A crash after staging leaves both valid; a crash after the vault
   * leaves the app holding the new one, and the next start confirms it. The confirmed file is the
   * persistent one, so the next `up` cannot bring the old secret back.
   */
  routes.post("/rotate", async (context) => {
    noStore(context);
    const token = currentInstallToken(config);
    if (!token || !offeredMatches(context, token))
      return context.json({ error: INSTALL_SETUP_REFUSAL }, 403);
    if (!config.file)
      return context.json(
        {
          error:
            "Rotation needs OPENBOT_INSTALL_TOKEN_FILE; an environment-only token cannot be rotated without a restart.",
        },
        409,
      );
    const body = (await context.req.json().catch(() => null)) as {
      token?: unknown;
    } | null;
    const next = typeof body?.token === "string" ? body.token.trim() : "";
    if (!next)
      return context.json(
        {
          error:
            "The app must supply the new install token it stored, so a crash cannot lock it out.",
        },
        400,
      );
    if (Buffer.byteLength(next, "utf8") < INSTALL_TOKEN_MIN_BYTES)
      return context.json(
        { error: "The new install token is shorter than the minimum." },
        400,
      );
    try {
      const staged = stageInstallToken(config, next);
      return context.json({ token: staged, pending: true }, 200, {
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      });
    } catch (error) {
      return context.json(
        {
          error:
            error instanceof Error && /differ/.test(error.message)
              ? "The new install token must differ from the current one."
              : "The install token could not be written. Nothing changed.",
        },
        error instanceof Error && /differ/.test(error.message) ? 400 : 500,
      );
    }
  });

  routes.post("/rotate/confirm", (context) => {
    noStore(context);
    const staged = pendingInstallToken(config);
    if (!staged)
      return context.json({ error: "There is no staged rotation." }, 409);
    if (!offeredMatches(context, staged))
      return context.json({ error: INSTALL_SETUP_REFUSAL }, 403);
    try {
      const confirmed = confirmInstallToken(config);
      if (!confirmed)
        return context.json({ error: "There is no staged rotation." }, 409);
      return context.json({ token: confirmed }, 200, {
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      });
    } catch {
      return context.json(
        { error: "The install token could not be confirmed. Nothing changed." },
        500,
      );
    }
  });

  routes.post("/rotate/cancel", (context) => {
    noStore(context);
    const token = currentInstallToken(config);
    if (!token || !offeredMatches(context, token))
      return context.json({ error: INSTALL_SETUP_REFUSAL }, 403);
    cancelInstallToken(config);
    return context.json({ cancelled: true }, 200, {
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    });
  });

  /*
   * What the native side needs before opening a window: is there a staged secret to reconcile?
   * Answered only to a caller that proves one of the two, so it tells a stranger nothing.
   */
  routes.get("/state", (context) => {
    noStore(context);
    const tokens = [
      currentInstallToken(config),
      pendingInstallToken(config),
    ].filter((token): token is string => Boolean(token));
    if (
      tokens.length === 0 ||
      !tokens.some((token) => offeredMatches(context, token))
    )
      return context.json({ error: INSTALL_SETUP_REFUSAL }, 403);
    return context.json(
      { pending: Boolean(pendingInstallToken(config)) },
      200,
      { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    );
  });

  return routes;
}

/**
 * Only a path on this origin. Parsed against a fixed origin so a protocol-relative path, an
 * absolute URL, a backslash (which browsers may treat as one) or a control character — including
 * the tab that `//evil.example` hides behind — cannot become another site. Returns the pathname,
 * search and hash the browser will actually request.
 */
export function safeDestination(raw: string | undefined): string {
  if (!raw) return "/";
  for (const character of raw) {
    const code = character.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return "/";
  }
  if (raw.includes("\\")) return "/";
  let parsed: URL;
  try {
    parsed = new URL(raw, "http://install.invalid");
  } catch {
    return "/";
  }
  if (parsed.origin !== "http://install.invalid") return "/";
  /*
   * A path that begins with two slashes is protocol-relative to a browser, and the parser folds
   * `/.//evil.example`, `/x/..//evil.example` and `/%2e//evil.example` into exactly that. The
   * `//` check has to run on the PARSED pathname, after dot-segment removal: the string came in
   * with one leading slash and left with two.
   */
  if (parsed.pathname.startsWith("//")) return "/";
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}
