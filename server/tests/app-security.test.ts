import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import {
  applyBaselineSecurityHeaders,
  BASELINE_SECURITY_HEADERS,
  CSP_HEADER,
  CSP_REPORT_ONLY_HEADER,
  contentSecurityPolicy,
  contentSecurityPolicyHeader,
  cspEnforced,
  withContentSecurityPolicy,
} from "../src/app-security";
import { parseTrustedProxyCidrs } from "../src/client-address";
import { loadConfig } from "../src/config";
import { normaliseAddress, ServerAddressError } from "../src/servers/address";
import {
  CLAIM_RATE_MAX_ATTEMPTS,
  createClaimRateLimiter,
  resolveClaimClientKey,
} from "../src/servers/claim-rate-limit";
import { testEnvironment } from "./support/environment";

/*
 * #407 (S-07): the policy the app's own HTML travels with, and the two places it is written.
 *
 * The desktop shell has its own copy in `tauri.conf.json` for the setup window, which Tauri serves
 * from the bundle and where the policy is enforced. The product window, though, loads the Turno this
 * computer runs, so the document that holds the person's session comes from the server — and there
 * the policy starts as Report-Only, so introducing it cannot break a screen for a person.
 */

const HERE = import.meta.dir;
const TAURI_CONFIG = join(HERE, "../../desktop/src-tauri/tauri.conf.json");

/** `a; b; c` → `{ a: ["b","c"], … }`, which is what a comparison of two copies needs. */
function directives(policy: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const part of policy.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out[name] = values.sort();
  }
  return out;
}

describe("the app's own policy", () => {
  test("the inline theme script is the only one allowed, and it carries a nonce", () => {
    const html = `<!doctype html><html><head>
      <script>document.documentElement.className = "dark"</script>
      <script type="module" crossorigin src="/assets/index.js"></script>
    </head><body><div id="root"></div></body></html>`;
    const { html: stamped, policy } = withContentSecurityPolicy(html);

    expect(stamped).toMatch(/<script nonce="[0-9a-f]{32}">/);
    expect(stamped).toContain(
      '<script type="module" crossorigin src="/assets/index.js">',
    );
    const nonce = stamped.match(/nonce="([0-9a-f]{32})"/)?.[1];
    expect(policy).toContain(`'nonce-${nonce}'`);
    expect(policy).toContain(
      "script-src 'self' 'wasm-unsafe-eval' https://js.stripe.com 'nonce-",
    );
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("base-uri 'self'");
    expect(policy).toContain("form-action 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
  });

  /*
   * THE LINE THAT MATTERS MOST (#407). A chat draws answers a model wrote from content the web can
   * shape, which is this app's largest XSS surface; `eval` there turns an injection into code that
   * runs. The policy refuses it, and this test is what makes that refusal a decision rather than a
   * state somebody can undo while chasing an unrelated console message.
   *
   * WebAssembly has its own permission, and it is needed: the code blocks' highlighter loads
   * shiki's oniguruma as `wasm-*.js`.
   */
  test("there is no eval, and WebAssembly is the only permission of that family", () => {
    const parsed = directives(contentSecurityPolicy("n0nce"));
    expect(parsed["script-src"]).not.toContain("'unsafe-eval'");
    expect(parsed["script-src"]).not.toContain("'unsafe-inline'");
    expect(parsed["script-src"]).toContain("'wasm-unsafe-eval'");
    for (const directive of Object.keys(parsed)) {
      expect(parsed[directive], directive).not.toContain("'unsafe-eval'");
    }
  });

  /*
   * A widening is a decision, so the list of what is more than this origin and WebAssembly is
   * fixed here: Stripe's own script, which the billing SDK injects, and nothing else. A future
   * permission fails this test until somebody writes down why.
   */
  test("nothing was added to script-src beyond the origin, wasm and Stripe", () => {
    const parsed = directives(contentSecurityPolicy("n0nce"));
    const beyond = parsed["script-src"].filter(
      (value) =>
        value !== "'self'" &&
        value !== "'wasm-unsafe-eval'" &&
        !value.startsWith("'nonce-"),
    );
    expect(beyond).toEqual(["https://js.stripe.com"]);
  });

  test("the same HTML gets a different nonce each time", () => {
    const one = withContentSecurityPolicy("<script>x()</script>");
    const two = withContentSecurityPolicy("<script>x()</script>");
    expect(one.policy).not.toBe(two.policy);
  });

  test("everything the app loads is allowed, and nothing else", () => {
    const parsed = directives(contentSecurityPolicy("n0nce"));
    expect(parsed["default-src"]).toEqual(["'self'"]);
    expect(parsed["img-src"]).toEqual(
      expect.arrayContaining(["data:", "blob:", "https:"]),
    );
    expect(parsed["connect-src"]).toEqual(
      expect.arrayContaining(["'self'", "https:", "wss:"]),
    );
    // `ws:` (any origin, any port) was the page's way to reach a server the agent started. The
    // app's own socket is added by exact origin (`contentSecurityPolicy(policy, origin)`); the
    // relay is wss:.
    expect(parsed["connect-src"]).not.toContain("ws:");
    expect(parsed["font-src"]).toEqual(["'self'"]);
    expect(parsed["media-src"]).toEqual(["blob:", "'self'"].sort());
    expect(parsed["frame-src"]).toEqual(
      expect.arrayContaining([
        "https://*.calendly.com",
        "https://js.stripe.com",
      ]),
    );
  });

  test("the page's own socket is allowed by its exact origin, not by ws:", () => {
    const parsed = directives(
      contentSecurityPolicy("n0nce", "http://127.0.0.1:13610"),
    );
    expect(parsed["connect-src"]).toContain("ws://127.0.0.1:13610");
    expect(parsed["connect-src"]).not.toContain("ws:");
    const tls = directives(
      contentSecurityPolicy("n0nce", "https://turno.example"),
    );
    expect(tls["connect-src"]).toContain("wss://turno.example");
    expect(tls["connect-src"]).not.toContain("ws:");
  });

  test("the server reports first, and enforces only when told", () => {
    const policy = contentSecurityPolicy("n0nce");
    expect(cspEnforced({})).toBe(false);
    expect(contentSecurityPolicyHeader(policy, {})).toEqual({
      [CSP_REPORT_ONLY_HEADER]: policy,
    });
    for (const off of ["", "false", "0", "yes", "1"]) {
      expect(cspEnforced({ SECURITY_CSP_ENFORCE: off })).toBe(false);
    }
    for (const on of ["true", "TRUE", " true "]) {
      expect(cspEnforced({ SECURITY_CSP_ENFORCE: on })).toBe(true);
    }
    expect(
      contentSecurityPolicyHeader(policy, { SECURITY_CSP_ENFORCE: "true" }),
    ).toEqual({ [CSP_HEADER]: policy });
  });

  test("the server's copy and the desktop's copy say the same thing", () => {
    const config = JSON.parse(readFileSync(TAURI_CONFIG, "utf8")) as {
      app: { security: { csp: string | null } };
    };
    const desktop = config.app.security.csp;
    expect(desktop).toBeTruthy();
    const ours = directives(contentSecurityPolicy("n0nce"));
    const theirs = directives(desktop as string);
    for (const name of [
      "default-src",
      "style-src",
      "img-src",
      "font-src",
      "media-src",
      "connect-src",
      "frame-src",
      "object-src",
      "base-uri",
      "form-action",
      "frame-ancestors",
    ]) {
      expect(theirs[name], name).toEqual(ours[name]);
    }
    // The same script policy apart from the nonce, which only the served document has.
    expect(theirs["script-src"]).toEqual(
      ours["script-src"].filter((value) => !value.startsWith("'nonce-")),
    );
    // And the desktop's copy refuses eval too: the setup window is the same app.
    expect(theirs["script-src"]).not.toContain("'unsafe-eval'");
  });

  test("baseline headers are applied without overwriting existing headers", () => {
    const headers = new Headers({ "content-type": "application/json" });
    applyBaselineSecurityHeaders(headers);
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    expect(headers.get("x-frame-options")).toBe("DENY");
    expect(BASELINE_SECURITY_HEADERS["x-frame-options"]).toBe("DENY");

    const custom = new Headers({ "x-frame-options": "SAMEORIGIN" });
    applyBaselineSecurityHeaders(custom);
    expect(custom.get("x-frame-options")).toBe("SAMEORIGIN");
  });

  test("the app's own HTML is served with the baseline headers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "openbot-404-html-"));
    await writeFile(
      join(dir, "index.html"),
      "<!doctype html><html><body>Turno</body></html>",
    );
    try {
      const app = createApp(loadConfig(testEnvironment({ APP_DIST_DIR: dir })));
      const response = await app.request("/");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(
        response.headers.get("content-security-policy-report-only") ??
          response.headers.get("content-security-policy"),
      ).toBeTruthy();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("createClaimRateLimiter resolves client address and bounds entries", () => {
    const limiter = createClaimRateLimiter({
      trustedProxyCidrs: "10.0.0.0/8",
      maxAttempts: CLAIM_RATE_MAX_ATTEMPTS,
      maxEntries: 3,
    });
    const now = 1_700_000_000_000;
    expect(
      limiter.keyFor({
        socketAddress: "93.184.216.34",
        forwardedFor: "1.1.1.1",
      }),
    ).toBe("93.184.216.34");
    expect(
      resolveClaimClientKey({
        socketAddress: "10.0.0.2",
        forwardedFor: "93.184.216.34",
        trustedProxies: parseTrustedProxyCidrs("10.0.0.0/8"),
      }),
    ).toBe("93.184.216.34");
    // Two clients behind the same production proxy keep two identities, not one bucket.
    expect(
      resolveClaimClientKey({
        socketAddress: "10.0.0.2",
        forwardedFor: "1.1.1.1",
        trustedProxies: parseTrustedProxyCidrs("10.0.0.0/8"),
      }),
    ).toBe("1.1.1.1");
    // Without a trusted proxy configured, a forged X-Forwarded-For cannot change the bucket.
    const noProxy = createClaimRateLimiter({ trustedProxyCidrs: "" });
    expect(
      noProxy.keyFor({
        socketAddress: "93.184.216.34",
        forwardedFor: "1.1.1.1",
      }),
    ).toBe("93.184.216.34");

    for (let i = 0; i <= CLAIM_RATE_MAX_ATTEMPTS; i += 1) {
      limiter.limited("peer-a", now + i);
    }
    expect(limiter.limited("peer-a", now + 10)).toBe(true);
    limiter.limited("peer-b", now + 20);
    limiter.limited("peer-c", now + 30);
    expect(limiter.limited("peer-a", now + 40)).toBe(true);
    limiter.limited("peer-d", now + 50);
    expect(limiter.size()).toBe(3);
    expect(limiter.limited("peer-a", now + 60)).toBe(true);
  });

  test("normaliseAddress accepts a person's server on public, LAN, Tailscale and loopback", () => {
    // The central server only stores the address; the person's app connects to it. Private home
    // networks, Tailscale CGNAT/MagicDNS and a public VPS are all legitimate (#404, #609 criteria).
    expect(normaliseAddress("turno.example/")).toBe("https://turno.example");
    expect(normaliseAddress("https://vps.example.com")).toBe(
      "https://vps.example.com",
    );
    expect(normaliseAddress("https://192.168.1.10")).toBe(
      "https://192.168.1.10",
    );
    expect(normaliseAddress("https://10.0.0.5")).toBe("https://10.0.0.5");
    expect(normaliseAddress("https://100.64.0.1")).toBe("https://100.64.0.1");
    expect(normaliseAddress("https://[fd00::1]")).toBe("https://[fd00::1]");
    expect(normaliseAddress("https://turno.tailnet.ts.net")).toBe(
      "https://turno.tailnet.ts.net",
    );
    expect(normaliseAddress("http://localhost:3001")).toBe(
      "http://localhost:3001",
    );
  });

  test("normaliseAddress still refuses cloud metadata and link-local", () => {
    for (const address of [
      "https://169.254.169.254",
      "https://169.254.1.1",
      "https://metadata.google.internal",
      "https://100.100.100.200",
      "https://[fd00:ec2::254]",
      "https://[fe80::1]",
      "https://[::ffff:169.254.169.254]",
    ]) {
      expect(() => normaliseAddress(address)).toThrow(ServerAddressError);
    }
  });
});
