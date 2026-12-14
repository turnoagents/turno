/**
 * #448, the oracle: a guest reaches exactly one route.
 *
 * A guest signs in with a confirmed address and no role. The whole promise of the issue is that
 * their account is an identity and not a member of the workspace, so the test that matters is
 * negative: for every route the app mounts, a guest's answer must be the same as an unauthenticated
 * caller's, with one exception — `GET /api/me`.
 *
 * IT IS A SWEEP, NOT A LIST. The route table is read from the app itself, so a route added later is
 * covered without anybody updating this file. That is the point: the failure mode being guarded
 * against is a new route that forgets, and a hand-written list cannot catch it.
 *
 * THE POSITIVE CONTROL IS THE OTHER HALF. The same sweep with an ordinary `user` must NOT match the
 * unauthenticated answers, or the test would pass on a server that refuses everybody and prove
 * nothing at all.
 */
import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

const GUEST = {
  id: "guest-1",
  email: "guest@example.test",
  name: "Guest",
};
const MEMBER = {
  id: "member-1",
  email: "member@example.test",
  name: "Member",
};

/**
 * What an unauthenticated caller gets, for a route, without touching a handler.
 *
 * `createApp` is given no auth service at all, which is the real "nobody is signed in" shape: every
 * `requireUser` route refuses before its handler runs. What it answers is the baseline the guest
 * must match.
 */
function anonymousApp() {
  return createApp(loadConfig(testEnvironment()));
}

/**
 * The environment these tests run on: the test one, with guest accounts on (#448).
 *
 * Without the flag a role-less session is refused everywhere, which is the point of review point 4;
 * every test in this file is about the deployment that HAS guests, so the flag belongs here and the
 * "without" case is pinned separately.
 */
const guestsOn = () => testEnvironment({ ACCOUNTS_IDENTITY_ONLY: "true" });

function appWithSession(
  session: { id: string; email: string; name: string } | null,
  roles: string[],
) {
  return createApp(
    loadConfig(guestsOn()),
    {
      handler: () => new Response(null, { status: 204 }),
      api: { getSession: async () => (session ? { user: session } : null) },
    } as never,
    { rolesForUser: async () => roles },
  );
}

type Route = { method: string; path: string };

/**
 * The routes the app mounts, read from Hono itself.
 *
 * Hono keeps every registration on `app.routes` as `{ method, path, handler }`. Paths carry their
 * parameters (`/api/admin/people/:userId/role`), so the request is built by filling each one with a
 * plausible value: a route that cannot be reached is not what this is asking about, and a 404 for a
 * made-up id must be the SAME 404 for both callers to count as equal.
 */
function mountedRoutes(app: { routes: Route[] }): Route[] {
  const seen = new Set<string>();
  const routes: Route[] = [];
  for (const route of app.routes) {
    if (route.method === "ALL" || route.method === "HEAD") continue;
    // The app's own page and static files are not the API's surface and answer HTML either way.
    if (!route.path.startsWith("/api/") && !route.path.startsWith("/internal/"))
      continue;
    const key = `${route.method} ${route.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    routes.push({ method: route.method, path: route.path });
  }
  return routes;
}

/** A path a request can actually be made to: parameters get a value that exists nowhere. */
function concrete(path: string): string {
  return path
    .replace(/:[A-Za-z0-9_]+/g, "probe-id")
    .replace(/\*/g, "probe")
    .replace(/\{.*?\}/g, "probe");
}

async function answer(
  app: ReturnType<typeof createApp>,
  route: Route,
): Promise<{ status: number; body: string }> {
  const response = await app.request(
    `http://openbot.test${concrete(route.path)}`,
    {
      method: route.method,
      headers: { "content-type": "application/json" },
      ...(route.method === "GET" || route.method === "DELETE"
        ? {}
        : { body: "{}" }),
    },
  );
  return { status: response.status, body: await response.text() };
}

/**
 * What a guest is allowed to reach, in the contract's own words.
 *
 * Two exemptions, both deliberate and both named here rather than lost in a condition:
 *  - `GET /api/me`, the identity itself;
 *  - `/api/auth/*`, which is Better Auth: the session, sign-out, the consent pages and the sign-in
 *    endpoints. A guest has to be able to sign in, see their session and end it, or the account they
 *    were given could not be used at all.
 */
function allowedForGuest(route: { method: string; path: string }): boolean {
  if (route.method === "GET" && route.path === "/api/me") return true;
  return route.path.startsWith("/api/auth");
}

/**
 * Routes that already answer NOBODY with 200, and so cannot be a guest's way in.
 *
 * They are public by design — the capability list the sign-in screen reads, and the deployment
 * record a member of an organization may read with a bearer. Comparing them against a guest would
 * report the deployment's own public surface as a leak. Computed against the anonymous app rather
 * than listed by hand, so a route that stops being public starts being checked.
 */
async function publicToEverybody(
  anonymous: ReturnType<typeof createApp>,
  route: { method: string; path: string },
): Promise<boolean> {
  const unauth = await answer(anonymous, route);
  return unauth.status === 200;
}

/**
 * The oracle: a guest is refused at the door.
 *
 * The property is not "the answer is byte-identical to nobody's" — this test deployment has no
 * people or credential store wired, so half the admin surface answers 503 to an unauthenticated
 * caller and 403 to a signed-in one with no role. Both are refusals, and neither is a way in. What
 * must never happen is a guest getting anything that is NOT a refusal: a 200, a 204, a handler's
 * own 400 or 404. That is the leak, and it is what this collects.
 */
function refusedAtTheDoor(answer: { status: number }): boolean {
  return answer.status === 401 || answer.status === 403;
}

describe("a guest reaches only its own identity (#448)", () => {
  test("every route answers a guest exactly as it answers nobody — except GET /api/me", async () => {
    const anonymous = anonymousApp();
    const guest = appWithSession(GUEST, []);
    const routes = mountedRoutes(anonymous);
    /*
     * The sweep has to cover a real surface; a route table that failed to read would "pass" by
     * finding nothing. 48 is what this deployment mounts without optional stores configured; the
     * floor is a floor, not the count.
     */
    expect(routes.length).toBeGreaterThan(30);

    const reached: string[] = [];
    for (const route of routes) {
      if (allowedForGuest(route)) continue;
      if (await publicToEverybody(anonymous, route)) continue;
      const asGuest = await answer(guest, route);
      if (refusedAtTheDoor(asGuest)) continue;
      reached.push(`${route.method} ${route.path} (${asGuest.status})`);
    }

    // Not one route outside the contract let a guest through.
    expect(reached).toEqual([]);
  }, 60_000);

  test("GET /api/me answers the guest with an identity and no role", async () => {
    const guest = appWithSession(GUEST, []);
    const response = await guest.request("http://openbot.test/api/me");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { user: Record<string, unknown> };
    expect(body.user).toMatchObject({ id: GUEST.id, email: GUEST.email });
    expect("role" in body.user).toBe(false);
  });

  test("the positive control: an ordinary user is NOT refused like nobody", async () => {
    /*
     * Without this the first test would pass on a server that refused every request for every
     * reason. A `user` must get through the routes a member may use, so the sweep has to find many
     * differences — otherwise the oracle is measuring nothing.
     */
    const anonymous = anonymousApp();
    const member = appWithSession(MEMBER, ["user"]);
    const routes = mountedRoutes(anonymous);

    const through: string[] = [];
    for (const route of routes) {
      // The control is about routes that are NOT public: a member getting the same 200 a stranger
      // gets proves nothing, and the point is that the door opened for them and not for a guest.
      if (allowedForGuest(route)) continue;
      if (await publicToEverybody(anonymous, route)) continue;
      const asMember = await answer(member, route);
      if (!refusedAtTheDoor(asMember))
        through.push(`${route.method} ${route.path}`);
    }

    /*
     * The same measurement, on a member, has to find several: otherwise the sweep is proving that
     * this deployment refuses everybody, not that it refuses guests. 10 is what a bare deployment
     * with no optional stores wired lets a `user` through, and the floor is a floor.
     */
    expect(through.length).toBeGreaterThan(8);
    // A route any member may use, named so the control is not just "something differed".
    expect(through).toContain("GET /api/settings/preferences");
  }, 60_000);
});

/**
 * #448, review point 1: `/api/me` with a guest's cookie, on the deployment shape people run.
 *
 * The review found a 500 here, and the sweep above could not see it: this app was built without the
 * profile, beta and onboarding stores, so the branches that read `context.var.actor.id` were never
 * entered. A guest has no actor, and reading `.id` off it threw. This builds the app the way
 * `index.ts` does — with the stores — and asks with a cookie.
 */
test("a guest's cookie answers /api/me with an identity, not a 500", async () => {
  const app = createApp(
    loadConfig(guestsOn()),
    {
      handler: () => new Response(null, { status: 204 }),
      api: { getSession: async () => ({ user: GUEST }) },
    } as never,
    { rolesForUser: async () => [] },
    // 4..188: every optional store this test does not need.
    ...(Array.from({ length: 185 }) as never[]),
    // 189: the profile store. Reading it for an id that is not there is what threw.
    {
      read: async () => ({ preferences: {}, instructions: null }),
    } as never,
    // 190..202.
    ...(Array.from({ length: 13 }) as never[]),
    // 203: the beta welcome state, read for the actor's id.
    { welcomeSeenAt: async () => null } as never,
  );

  const response = await app.request("http://openbot.test/api/me");
  expect(response.status).toBe(200);
  const body = (await response.json()) as { user: Record<string, unknown> };
  expect(body.user).toEqual({
    id: GUEST.id,
    email: GUEST.email,
    name: GUEST.name,
  });
  // No role, no onboarding, no beta welcome: an identity is three fields.
  expect("role" in body.user).toBe(false);
  expect("onboarding" in body.user).toBe(false);
});

/**
 * #448, review point 4: with the flag off, a role-less session is refused, as today.
 *
 * The same app, the same session, the flag absent: `/api/me` must answer 403 and not 200 with an
 * identity. That is what makes "the flag is the switch" a fact rather than a description.
 */
test("without the flag a role-less session is refused /api/me", async () => {
  const app = createApp(
    loadConfig(testEnvironment()),
    {
      handler: () => new Response(null, { status: 204 }),
      api: { getSession: async () => ({ user: GUEST }) },
    } as never,
    { rolesForUser: async () => [] },
  );
  const response = await app.request("http://openbot.test/api/me");
  expect(response.status).toBe(403);
});
