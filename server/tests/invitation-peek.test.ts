import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { PeopleInvitations } from "../src/people/invitations";
import { createInvitationAcceptRoutes } from "../src/people/provisioning-routes";

/**
 * #377, D18 — the invitation link is read before the form.
 *
 * A spent or made-up token used to draw the whole form and only refuse after the password. The
 * screen now asks `GET /api/invitations?token=…` on load; this pins what that route answers, and
 * that a live link names only the invited address.
 */

function appWith(peek: PeopleInvitations["peek"]) {
  const invitations = {
    peek,
    accept: async () => ({ email: "new@example.test", passwordAuth: true }),
  } as unknown as PeopleInvitations;
  const app = new Hono();
  app.route("/api/invitations", createInvitationAcceptRoutes({ invitations }));
  return (query: string) =>
    app.request(`http://openbot.test/api/invitations${query}`);
}

describe("reading an invitation link (#377, D18)", () => {
  test("a live link names the invited address", async () => {
    const request = appWith(async () => ({ email: "beatriz@example.test" }));
    const response = await request("?token=live-token");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ email: "beatriz@example.test" });
  });

  test("a spent or made-up link is a 404 with the sentence the screen shows", async () => {
    const request = appWith(async () => null);
    const response = await request("?token=spent-token");

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "invalid_invitation",
      message: "This invitation link is not valid or has expired.",
    });
  });

  test("it reads the token the URL carries, and nothing else", async () => {
    const seen: unknown[] = [];
    const request = appWith(async (token) => {
      seen.push(token);
      return null;
    });

    await request("?token=abc123");
    await request("");

    expect(seen).toEqual(["abc123", undefined]);
  });

  test("the answer is the same for every bad token, so it says nothing about addresses", async () => {
    const request = appWith(async () => null);
    const spent = await (await request("?token=spent")).json();
    const madeUp = await (await request("?token=made-up")).json();

    expect(spent).toEqual(madeUp);
  });
});
