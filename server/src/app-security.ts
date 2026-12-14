/**
 * The Content-Security-Policy the app's own HTML is served with (#407, the audit's S-07).
 *
 * WHY IT IS HERE and not only in `desktop/src-tauri/tauri.conf.json`. Tauri's `csp` is injected into
 * the HTML the app serves from its own bundle, which is the setup window. The window that shows the
 * product navigates to the Turno this computer runs (`show_openbot` → `http://127.0.0.1:<port>`), or
 * to the relay of a Turno elsewhere, so the document that actually holds the person's session comes
 * from THIS server. A policy that does not travel with that document protects nothing.
 *
 * WHAT EACH SOURCE IS FOR, all read out of the code or measured on the running app:
 *
 * - `script-src 'self' 'wasm-unsafe-eval' https://js.stripe.com`: the bundle has one inline
 *   `<script>` — the theme, which sets the class on `<html>` before paint — and it carries a nonce
 *   produced here. Everything else is a file. `'wasm-unsafe-eval'` is what lets a WebAssembly module
 *   run at all: the code blocks load shiki's oniguruma, which ships as `wasm-*.js` calling
 *   `WebAssembly.instantiate`. Without it Chrome refuses the module and the chat's highlighting
 *   dies. `https://js.stripe.com` is Stripe's own script, which the billing SDK injects for the
 *   embedded checkout.
 *
 *   `'unsafe-eval'` IS NOT HERE, ON PURPOSE. The proof found one library asking for it: the diagram
 *   renderer Streamdown carries (`mermaid-*.js`), whose own copy of Zod builds validators with
 *   `new Function`. A chat draws answers a model wrote from content the web can shape, which is this
 *   app's largest XSS surface, and `eval` turns an injection there into code that runs. The product
 *   does not draw diagrams — nothing in `app/src` uses mermaid and neither is a dependency — so the
 *   permission paid for a feature nobody has. Turning mermaid off was the cheaper side of that
 *   trade (`lib/markdown.ts`), and a test fails if this directive ever grows again.
 * - `style-src 'self' 'unsafe-inline'`: the app sets inline styles heavily (`style={{…}}`), and a
 *   style cannot read a session.
 * - `img-src`: `data:` for the brand marks and logos drawn as data URLs, `blob:` for an avatar read
 *   from a file before upload (`avatar-picker`) and for the screen frames the computer pane turns
 *   into an image, and `https:` for a Bot's `avatarImageUrl` and a person's picture, which come from
 *   the identity provider.
 * - `font-src 'self'`: Inter is bundled by `@fontsource-variable/inter`, no font CDN.
 * - `media-src 'self' blob:`: a recording read back from a Blob.
 * - `connect-src 'self' https: wss:`: `/api` on this origin; the account's servers, which are
 *   added at runtime and can be any HTTPS host (`/api/servers`, #392); and the WebSockets — the
 *   channel events and the computer's terminal (`live-terminal.tsx`), same-origin in production
 *   (`lib/socket-url.ts`) and `wss:` through a relay. `ws:` is deliberately absent: it allowed a
 *   socket to any loopback port, which let a server the agent started reach this page's session.
 * - `frame-src`: the `srcDoc` previews of a delivered file (`delivered-file-panel`), which are
 *   `blob:`/`'self'`, and the booking calendar's frames — the same origins
 *   `outside_links::loads_in_a_frame` already lets through.
 * - `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`.
 *
 * REPORT-ONLY FIRST. The server sends it as `Content-Security-Policy-Report-Only` until an operator
 * asks for enforcement (`SECURITY_CSP_ENFORCE=true`, see `contentSecurityPolicyHeader`), so bringing
 * a policy this broad to a product this wide cannot break a screen for a person on the day it ships.
 *
 * The same policy, without the nonce, is written in `desktop/src-tauri/tauri.conf.json` for the
 * setup window, and there it is enforced; a test keeps the two in step
 * (`server/tests/app-security.test.ts`).
 */
export function contentSecurityPolicy(
  nonce: string,
  pageOrigin?: string,
): string {
  /*
   * The page's own WebSocket, by its exact origin. `'self'` covers ws in Chromium but not in
   * WebKit (bugs.webkit.org 201591): with the policy enforced on the personal app, the terminal's
   * same-origin socket would be blocked on the Mac. `ws://<this host>` is one origin, not `ws:`
   * for every port, which is the hole the review found.
   */
  const ownSocket = pageOrigin?.startsWith("http")
    ? ` ${pageOrigin.replace(/^http/, "ws")}`
    : "";
  return [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval' https://js.stripe.com 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self'",
    "media-src 'self' blob:",
    `connect-src 'self' https: wss:${ownSocket}`,
    "frame-src 'self' blob: https://*.calendly.com https://calendly.com https://*.recaptcha.net https://recaptcha.net https://js.stripe.com https://m.stripe.network",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** The header the policy travels in: Report-Only unless the operator asked for enforcement. */
export const CSP_HEADER = "content-security-policy";
export const CSP_REPORT_ONLY_HEADER = "content-security-policy-report-only";

/**
 * Whether the policy is enforced rather than only reported.
 *
 * Off by default, and read from the environment on every response so a deployment can turn it on
 * without a rebuild. `SECURITY_CSP_ENFORCE=true` switches it; anything else leaves the report-only
 * header, which changes nothing for a person and still names every violation in the console.
 */
export function cspEnforced(
  environment: Record<string, string | undefined> = process.env,
): boolean {
  return environment.SECURITY_CSP_ENFORCE?.trim().toLowerCase() === "true";
}

/** The header pair for `policy`, in the mode the environment asks for. */
export function contentSecurityPolicyHeader(
  policy: string,
  environment: Record<string, string | undefined> = process.env,
): Record<string, string> {
  return {
    [cspEnforced(environment) ? CSP_HEADER : CSP_REPORT_ONLY_HEADER]: policy,
  };
}

/**
 * Baseline response hardening headers applied across `/api/*`, installer scripts, and HTML (#404, M-01).
 *
 * `frame-ancestors 'none'` in CSP is sent in `Content-Security-Policy-Report-Only` until an operator
 * enables `SECURITY_CSP_ENFORCE=true`, so `x-frame-options: DENY` provides enforced clickjacking
 * protection by default. `x-content-type-options: nosniff` and `referrer-policy` now travel on API
 * and script responses as well as HTML documents.
 */
export const BASELINE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
};

/** Sets any missing baseline hardening headers without overwriting route-specific values. */
export function applyBaselineSecurityHeaders(headers: Headers): void {
  for (const [name, value] of Object.entries(BASELINE_SECURITY_HEADERS)) {
    if (!headers.has(name)) {
      headers.set(name, value);
    }
  }
}

/**
 * The app's HTML with each inline `<script>` given `nonce`, and the policy that allows exactly those.
 *
 * A nonce rather than a hash: the app's `index.html` is built by Vite from `app/index.html`, whose
 * theme script is small and fixed, but a hash would have to be recomputed here on every build and
 * would fail silently — with the theme simply not applied — the first time somebody edited it. The
 * nonce is per response and cannot be guessed by an injected script.
 */
export function withContentSecurityPolicy(
  html: string,
  pageOrigin?: string,
): {
  html: string;
  policy: string;
} {
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const stamped = html.replace(
    /<script(?![^>]*\bsrc=)/g,
    `<script nonce="${nonce}"`,
  );
  return { html: stamped, policy: contentSecurityPolicy(nonce, pageOrigin) };
}
