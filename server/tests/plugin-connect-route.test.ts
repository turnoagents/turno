import { afterEach, describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { currentEdition, setEdition } from "../src/edition";
import { createPluginRoutes } from "../src/plugins/routes";
import {
  CatalogueEntryUnknownError,
  type OAuthClient,
} from "../src/plugins/store";

/**
 * `POST /servers/:id/connect`, for a dynamically registered vendor.
 *
 * Notion has no administrator step: nobody pastes a client id, so the first person to connect is
 * the one who makes the deployment introduce itself (RFC 7591) to the vendor. Google Drive is the
 * regression pin for the OLD behaviour, which must survive unchanged for a manually registered
 * vendor: no stored client is still a 409 telling an administrator to add one, and registration is
 * never attempted for it.
 */

/** A real key shape: base64 over 32 bytes, which is what the deployment's own check demands. */
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

function signedIn(
  role: "admin" | "user" = "user",
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    context.set("actor", {
      id: "user-1",
      email: "person@openbot.test",
      role,
    } as never);
    await next();
  };
}

function app(
  store: {
    oauthClientFor: (serverId: string) => Promise<OAuthClient | null>;
    ensureOAuthClient: (
      serverId: string,
      by: string,
    ) => Promise<OAuthClient | null>;
  },
  role: "admin" | "user" = "user",
) {
  const routes = createPluginRoutes(
    {
      // The provider these rows belong to, which the routes read rather than guess.
      brokerProvider: "composio" as const,
      /*
       * The read that decides whether this is a brokered row, which the handler makes before
       * anything about the consent flow. None of these vendors is one: a brokered app is reached
       * through Composio and enters none of the flow these tests are about. `undefined` is an id
       * naming no row, which falls through to the flow below exactly as a non-brokered row does.
       */
      serverAddress: async () => undefined,
      ...store,
    } as never,
    signedIn(role),
    async () => true,
    {
      publicUrl: "https://openbot.example",
      appUrl: "https://app.example",
      encryptionKey: ENCRYPTION_KEY,
      // Only the callback asks this. Every test here stops at the authorization URL.
      personHasAccess: async () => true,
    },
  );
  return new Hono().route("/api/plugins", routes);
}

const editionBefore = currentEdition();
afterEach(() => setEdition(editionBefore));

describe("connecting a dynamically registered vendor", () => {
  test("registers a client on first connect and mints an authorization URL with it", async () => {
    const ensureCalls: { serverId: string; by: string }[] = [];
    const hono = app({
      oauthClientFor: async () => null,
      ensureOAuthClient: async (serverId, by) => {
        ensureCalls.push({ serverId, by });
        return { clientId: "dyn-1", clientSecret: "" };
      },
    });

    const response = await hono.request(
      "http://t/api/plugins/servers/notion/connect",
      { method: "POST" },
    );

    expect(response.status).toBe(200);
    expect(ensureCalls).toEqual([
      { serverId: "notion", by: "person@openbot.test" },
    ]);

    const body = (await response.json()) as { authorizationUrl: string };
    const url = new URL(body.authorizationUrl);
    expect(url.host).toBe("mcp.notion.com");
    expect(url.pathname).toBe("/authorize");
    expect(url.searchParams.get("client_id")).toBe("dyn-1");
  });

  /**
   * One answer for two states, because there is one thing to do about either.
   *
   * A vendor that turned this deployment down and a vendor that could not be reached both leave
   * `ensureOAuthClient` with no client, and the person pressing Connect has the same next step
   * whichever it was. The sentence says both rather than naming the wrong one confidently; which it
   * actually was is in the log, where it is of use to somebody who can act on it.
   */
  test("a registration that produced no client answers 502, naming the vendor", async () => {
    const ensureCalls: { serverId: string; by: string }[] = [];
    const hono = app({
      oauthClientFor: async () => null,
      ensureOAuthClient: async (serverId, by) => {
        ensureCalls.push({ serverId, by });
        return null;
      },
    });

    const response = await hono.request(
      "http://t/api/plugins/servers/notion/connect",
      { method: "POST" },
    );

    expect(response.status).toBe(502);
    expect(ensureCalls.length).toBe(1);
    const body = (await response.json()) as { error: string };
    expect(body.error).toBe("oauth_client_registration_failed");
  });
});

describe("connecting a manually registered vendor (regression pin)", () => {
  test("still 409s with no client registered, and never attempts self-registration", async () => {
    const ensureCalls: { serverId: string; by: string }[] = [];
    const hono = app({
      oauthClientFor: async () => null,
      ensureOAuthClient: async (serverId, by) => {
        ensureCalls.push({ serverId, by });
        return { clientId: "should-not-happen", clientSecret: "x" };
      },
    });

    const response = await hono.request(
      "http://t/api/plugins/servers/google-drive/connect",
      { method: "POST" },
    );

    expect(response.status).toBe(409);
    expect(ensureCalls).toEqual([]);
    const body = (await response.json()) as {
      error: string;
      canConfigure: boolean;
    };
    expect(body.error).toBe("oauth_client_missing");
    expect(body.canConfigure).toBe(false);
  });
});

/**
 * WHO CAN FINISH THE SETUP. The sentence used to be the same for everybody, so an administrator
 * read "ask an admin" about the one step only they could take, and the personal edition sent its
 * only person to an administrator who does not exist. The answer is a code and a flag: the app
 * draws Configure for whoever can act and Ask the administrator for whoever cannot.
 */
describe("who can finish a missing OAuth client", () => {
  test("a member cannot, an administrator can, and the personal edition's one person can", async () => {
    const cases = [
      { role: "user" as const, edition: "team" as const, expected: false },
      { role: "admin" as const, edition: "team" as const, expected: true },
      { role: "user" as const, edition: "personal" as const, expected: true },
    ];
    for (const item of cases) {
      setEdition(item.edition);
      try {
        const hono = app(
          {
            oauthClientFor: async () => null,
            ensureOAuthClient: async () => null,
          },
          item.role,
        );
        const response = await hono.request(
          "http://t/api/plugins/servers/google-sheets/connect",
          { method: "POST" },
        );
        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({
          error: "oauth_client_missing",
          canConfigure: item.expected,
        });
      } finally {
        setEdition("team");
      }
    }
  });
});

/**
 * Connecting a catalogue vendor that nobody has added to this deployment.
 *
 * The entry exists, so the handler gets past every check it makes about the vendor, and then asks the
 * store for a client — which cannot answer, because there is no server row to hold one. That is an
 * administrator's missing step and the person pressing Connect can do nothing about it, so it is the
 * same 409 as a vendor whose client an administrator has not pasted in yet. It used to be a 500: an
 * unhandled `CatalogueEntryUnknownError` out of `ensureOAuthClient`.
 */
describe("connecting a vendor this deployment has not added", () => {
  test("is the 409 an administrator can act on, not a 500", async () => {
    const hono = app({
      oauthClientFor: async () => null,
      ensureOAuthClient: async (serverId) => {
        throw new CatalogueEntryUnknownError(serverId);
      },
    });

    const response = await hono.request(
      "http://t/api/plugins/servers/notion/connect",
      { method: "POST" },
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as {
      error: string;
      canConfigure: boolean;
    };
    expect(body.error).toBe("app_not_added");
    expect(body.canConfigure).toBe(false);
  });
});
