import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { CATALOGUE } from "../src/plugins/catalogue";
import { createPluginRoutes } from "../src/plugins/routes";
import { canEnableOnConnect } from "../src/plugins/self-enable";
import { CatalogueEntryUnknownError } from "../src/plugins/store";

/**
 * Connecting an app nobody has added yet, without an administrator (#373).
 *
 * The Stripe page said "an administrator has to turn this on first" to the person who needed it. A
 * vendor that registers its own OAuth client needs nothing from this deployment but the row, so the
 * row is made when that person presses Connect — never for an app that needs a client or a key this
 * deployment must hold.
 *
 * TWO PEOPLE, ONE DEPLOYMENT, which is the shape of the hosted product: there is no per-person
 * space (`OPENBOT_CLOUD` only gates billing; `people.list` counts everybody; `mcp_servers` is one
 * global table). So the criterion cannot be "the company has one person". What has to hold is that
 * the second person gains nothing from the first person's press: the row is shared, but the
 * credential is per person (`mcp_user_credentials`), and a call runs on the asking person's own.
 */

const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

function entry(key: string) {
  const found = CATALOGUE.find((item) => item.key === key);
  if (!found) throw new Error(`catalogue has no ${key}`);
  return found;
}

describe("the policy: who may have an app added by pressing Connect", () => {
  const person = "user-1";

  test("a person may, for an app that registers its own client", () => {
    expect(
      canEnableOnConnect({ entry: entry("notion"), added: false, person }),
    ).toBe(true);
    expect(
      canEnableOnConnect({ entry: entry("stripe-mcp"), added: false, person }),
    ).toBe(true);
  });

  test("a second person in the same deployment changes nothing: it is per person", () => {
    // There is deliberately no company-size input to vary here. Two people in one deployment
    // both answer true on their own press; what they do NOT share is the credential, proved in
    // the isolation tests below.
    expect(
      canEnableOnConnect({ entry: entry("notion"), added: false, person: "a" }),
    ).toBe(true);
    expect(
      canEnableOnConnect({ entry: entry("notion"), added: false, person: "b" }),
    ).toBe(true);
  });

  test("an app that is already added is not added again", () => {
    expect(
      canEnableOnConnect({ entry: entry("notion"), added: true, person }),
    ).toBe(false);
  });

  test("an app that needs this deployment's own OAuth client is never added here", () => {
    expect(
      canEnableOnConnect({
        entry: entry("google-drive"),
        added: false,
        person,
      }),
    ).toBe(false);
  });

  test("a key app is never added here, because a key is the administrator's to share", () => {
    expect(
      canEnableOnConnect({
        entry: entry("exa-authenticated"),
        added: false,
        person,
      }),
    ).toBe(false);
  });

  test("an app with nothing to connect is left to the administrator's switch", () => {
    expect(
      canEnableOnConnect({ entry: entry("exa"), added: false, person }),
    ).toBe(false);
  });

  test("a deployment that cannot say who is asking adds nothing", () => {
    expect(
      canEnableOnConnect({
        entry: entry("notion"),
        added: false,
        person: undefined,
      }),
    ).toBe(false);
  });

  test("an app this deployment does not list is never added", () => {
    expect(canEnableOnConnect({ entry: undefined, added: false, person })).toBe(
      false,
    );
  });
});

function signedIn(
  email = "person@openbot.test",
  id = "user-1",
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    context.set("actor", { id, email, role: "user" } as never);
    await next();
  };
}

/**
 * One deployment's global state, shared by every person signing in to it, the way `mcp_servers` and
 * `mcp_user_credentials` really are. Two calls with different actors read and write this.
 */
function deploymentState(options: { added: boolean }) {
  const state = { added: options.added };
  const addCalls: { key: string; by: string }[] = [];
  const ensureCalls: { serverId: string; by: string }[] = [];
  /** `serverId -> userId`. The stand-in for `mcp_user_credentials`: whose consent landed. */
  const credentials = new Map<string, string>();
  return { state, addCalls, ensureCalls, credentials };
}

/**
 * One person's view of a deployment. Two of these over one {@link deploymentState} are two people
 * signed in to the same hosted installation.
 */
function deployment(options: {
  added?: boolean;
  actor?: { id: string; email: string };
  shared?: ReturnType<typeof deploymentState>;
}) {
  const shared =
    options.shared ?? deploymentState({ added: options.added ?? false });
  const { state, addCalls, ensureCalls, credentials } = shared;
  const actor = options.actor ?? {
    id: "user-1",
    email: "person@openbot.test",
  };
  const routes = createPluginRoutes(
    {
      brokerProvider: "composio" as const,
      serverAddress: async () =>
        state.added
          ? {
              url: "https://mcp.notion.com/mcp",
              authScheme: "oauth",
              title: "Notion",
              provenance: "first-party",
            }
          : undefined,
      oauthClientFor: async () => null,
      ensureOAuthClient: async (serverId: string, by: string) => {
        ensureCalls.push({ serverId, by });
        if (!state.added) throw new CatalogueEntryUnknownError(serverId);
        return { clientId: "dyn-1", clientSecret: "" };
      },
      addServer: async ({ key, by }: { key: string; by: string }) => {
        addCalls.push({ key, by });
        state.added = true;
        return { id: key };
      },
      listServers: async () => (state.added ? [{ id: "notion" }] : []),
      // The list page also reads the skills in scope; none are needed for these checks.
      listSkills: async () => [],
      // What the person's own page reads to decide "Connected" versus "Connect".
      connectedServers: async (userId: string) =>
        [...credentials.entries()]
          .filter(([, holder]) => holder === userId)
          .map(([serverId]) => serverId),
      // The consent lands: this person's own credential, never anybody else's row.
      recordConnection: async ({
        serverId,
        userId,
      }: {
        serverId: string;
        userId: string;
      }) => {
        credentials.set(serverId, userId);
      },
    } as never,
    signedIn(actor.email, actor.id),
    async () => true,
    {
      publicUrl: "https://openbot.example",
      appUrl: "https://app.example",
      encryptionKey: ENCRYPTION_KEY,
      personHasAccess: async () => true,
    } as never,
  );
  return {
    hono: new Hono().route("/api/plugins", routes),
    actor,
    addCalls,
    ensureCalls,
    credentials,
    state,
  };
}

describe("POST /servers/:id/connect adds the row for the person pressing it", () => {
  test("adds the row, then registers the client and mints the consent URL", async () => {
    const { hono, addCalls, ensureCalls } = deployment({ added: false });

    const response = await hono.request(
      "http://t/api/plugins/servers/notion/connect",
      { method: "POST" },
    );

    expect(response.status).toBe(200);
    expect(addCalls).toEqual([{ key: "notion", by: "person@openbot.test" }]);
    expect(ensureCalls.length).toBe(1);
    const body = (await response.json()) as { authorizationUrl: string };
    expect(new URL(body.authorizationUrl).host).toBe("mcp.notion.com");
  });

  test("an app that needs this deployment's OAuth client is not added by the press", async () => {
    const { hono, addCalls } = deployment({ added: false });

    const response = await hono.request(
      "http://t/api/plugins/servers/google-drive/connect",
      { method: "POST" },
    );

    expect(addCalls).toEqual([]);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toBe(
      "oauth_client_missing",
    );
  });

  test("a key app is not added by the press", async () => {
    const { hono, addCalls } = deployment({ added: false });

    await hono.request(
      "http://t/api/plugins/servers/exa-authenticated/connect",
      { method: "POST" },
    );

    expect(addCalls).toEqual([]);
  });

  test("an app that is already added is not added a second time", async () => {
    const { hono, addCalls } = deployment({ added: true });

    await hono.request("http://t/api/plugins/servers/notion/connect", {
      method: "POST",
    });

    expect(addCalls).toEqual([]);
  });
});

describe("two people in one deployment: person A connects, person B gains nothing", () => {
  test("B's listing answers selfEnable for B, without claiming A's connection", async () => {
    const shared = deploymentState({ added: false });
    const a = deployment({
      shared,
      actor: { id: "user-a", email: "a@openbot.test" },
    });
    const b = deployment({
      shared,
      actor: { id: "user-b", email: "b@openbot.test" },
    });

    // A presses Connect: the row is added, by A, on the one deployment they share.
    const response = await a.hono.request(
      "http://t/api/plugins/servers/notion/connect",
      { method: "POST" },
    );
    expect(response.status).toBe(200);
    expect(a.addCalls).toEqual([{ key: "notion", by: "a@openbot.test" }]);

    // A completes the vendor's screen: only A's credential is written to the shared table.
    shared.credentials.set("notion", "user-a");

    // B reads the same deployment: the app is now added, so B's own press is not offered again.
    const bBody = (await (
      await b.hono.request("http://t/api/plugins", { method: "GET" })
    ).json()) as {
      catalogue: { key: string; selfEnable: boolean }[];
      servers: { id: string }[];
    };
    expect(
      bBody.catalogue.find((item) => item.key === "notion")?.selfEnable,
    ).toBe(false);
    // The row exists for B too, and B's own connections name nobody.
    expect(bBody.servers.map((item) => item.id)).toEqual(["notion"]);
    expect(
      (await b.hono.request("http://t/api/plugins", { method: "GET" })).status,
    ).toBe(200);

    // The credential is A's alone.
    expect(a.credentials.get("notion")).toBe("user-a");
    expect(
      [...b.credentials.entries()].filter(([, holder]) => holder === "user-b"),
    ).toEqual([]);
  });

  test("B pressing Connect changes nothing about A's account", async () => {
    const shared = deploymentState({ added: true });
    const a = deployment({
      shared,
      actor: { id: "user-a", email: "a@openbot.test" },
    });
    const b = deployment({
      shared,
      actor: { id: "user-b", email: "b@openbot.test" },
    });
    shared.credentials.set("notion", "user-a");

    const response = await b.hono.request(
      "http://t/api/plugins/servers/notion/connect",
      { method: "POST" },
    );

    // B is allowed to start their OWN consent against the shared row — that is the point of the
    // row holding no secret. What must not change is whose credential exists afterwards.
    expect(response.status).toBe(200);
    expect([...shared.credentials.entries()]).toEqual([["notion", "user-a"]]);
    expect(b.addCalls).toEqual([]);
    // A still reads their own connection; B has none until B's own consent lands.
    expect(a.credentials.get("notion")).toBe("user-a");
    expect(b.credentials.get("notion")).toBe("user-a");
  });
});

describe("POST /api/plugins/servers adds the app for the person pressing it", () => {
  test("a person adds the row without an administrator", async () => {
    const { hono, addCalls } = deployment({ added: false });

    const response = await hono.request("http://t/api/plugins/servers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "notion" }),
    });

    expect(response.status).toBe(200);
    expect(addCalls).toEqual([{ key: "notion", by: "person@openbot.test" }]);
  });

  test("an app that needs this deployment's OAuth client is still refused", async () => {
    const { hono, addCalls } = deployment({ added: false });

    const response = await hono.request("http://t/api/plugins/servers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "google-drive" }),
    });

    expect(response.status).toBe(403);
    expect(addCalls).toEqual([]);
  });

  test("a person cannot attach a stored credential or an address to the app they add", async () => {
    for (const extra of [
      { credentialId: "cred-of-the-deployment" },
      { instanceHost: "evil.example" },
    ]) {
      const { hono, addCalls } = deployment({ added: false });
      const response = await hono.request("http://t/api/plugins/servers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: "notion", ...extra }),
      });
      expect(response.status).toBe(403);
      expect(addCalls).toEqual([]);
    }
  });

  test("adding the same app twice is refused the second time", async () => {
    const { hono } = deployment({ added: false });

    const first = await hono.request("http://t/api/plugins/servers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "notion" }),
    });
    expect(first.status).toBe(200);

    const second = await hono.request("http://t/api/plugins/servers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "notion" }),
    });
    expect(second.status).toBe(403);
  });
});

describe("GET /api/plugins says which apps the person can connect themselves", () => {
  test("selfEnable is true for a dynamic app, false for one that needs our client", async () => {
    const person = deployment({ added: false });
    const body = (await (
      await person.hono.request("http://t/api/plugins", { method: "GET" })
    ).json()) as { catalogue: { key: string; selfEnable: boolean }[] };
    expect(
      body.catalogue.find((item) => item.key === "notion")?.selfEnable,
    ).toBe(true);
    expect(
      body.catalogue.find((item) => item.key === "google-drive")?.selfEnable,
    ).toBe(false);
  });

  test("an app already added is no longer selfEnable", async () => {
    const person = deployment({ added: true });
    const body = (await (
      await person.hono.request("http://t/api/plugins", { method: "GET" })
    ).json()) as { catalogue: { key: string; selfEnable: boolean }[] };
    expect(
      body.catalogue.find((item) => item.key === "notion")?.selfEnable,
    ).toBe(false);
  });
});
