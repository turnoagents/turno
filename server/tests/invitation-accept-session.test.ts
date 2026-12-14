import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { PeopleInvitations } from "../src/people/invitations";
import { createInvitationAcceptRoutes } from "../src/people/provisioning-routes";

/**
 * #278 — the public accept route refuses a browser that is already signed in.
 *
 * The screen is the first line; this is the line that still holds when the request does not come
 * from the screen at all. A session at this point means the invitation would create or verify an
 * account while the browser keeps somebody else's cookie, so nothing is accepted.
 */

function appWith(
  currentUser?: (headers: Headers) => Promise<{ id: string } | null>,
) {
  let accepted = 0;
  const invitations = {
    accept: async () => {
      accepted += 1;
      return { email: "new@example.test", passwordAuth: true };
    },
  } as unknown as PeopleInvitations;
  const routes = createInvitationAcceptRoutes({
    invitations,
    ...(currentUser ? { currentUser } : {}),
  });
  const app = new Hono();
  app.route("/api/invitations", routes);
  return {
    accepted: () => accepted,
    request: () =>
      app.request("http://openbot.test/api/invitations/accept", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "invitation-token" }),
      }),
  };
}

describe("invitation acceptance with a session", () => {
  test("without a session, the invitation is accepted", async () => {
    const { request, accepted } = appWith();
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      email: "new@example.test",
    });
    expect(accepted()).toBe(1);
  });

  test("with a session, it refuses 409 and creates nobody", async () => {
    const { request, accepted } = appWith(async () => ({ id: "admin-1" }));
    const response = await request();
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("signed_in_as_other");
    expect(accepted()).toBe(0);
  });
});
