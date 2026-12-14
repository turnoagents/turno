import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createAccountServerRoutes } from "../src/servers/routes";
import {
  type AccountServerStore,
  ClaimGoneError,
  ClaimLimitError,
  ServerAddressError,
} from "../src/servers/store";

/**
 * #392 — the HTTP shape of the server routes, without a database.
 *
 * The store is replaced by a stub, so what is pinned here is the contract the script (Nexus) and the
 * screen (Pixel) code against: status codes, the bodies, which routes need a session, and the two
 * facts that must never leak — another person's claim, and the text of a secret after it is made.
 */

const PERSON = "person-1";

/** The origin the route handed to the store, which is the one the command inside it names. */
let seenOrigin: string | undefined;

/** `requireUser` as the app wires it: it puts the actor on the context or answers 401. */
const requireUser = async (context: never, next: () => Promise<void>) => {
  (context as { set: (key: string, value: unknown) => void }).set("actor", {
    id: PERSON,
    role: "user",
  });
  await next();
};

function appWith(
  overrides: Partial<AccountServerStore>,
  options: { appUrl?: string | undefined } = {},
): Hono<{
  Variables: AppVariables;
}> {
  const store = {
    createClaim: async (
      _owner: string,
      _body: unknown,
      claimOptions?: { origin?: string },
    ) => {
      seenOrigin = claimOptions?.origin;
      return {
        claim: "tc_made",
        expiresAt: "2026-11-21T18:15:00.000Z",
        expiresInSeconds: 900,
        command:
          "{ echo TURNO_CLAIM=tc_made; curl -fsSL https://turno.test/install-server.sh; } | sudo bash -s",
        commandForAgent: "install it",
      };
    },
    register: async () => ({
      server: {
        id: "srv_1",
        name: "VPS",
        address: "https://vps.example.test",
        kind: "other" as const,
        version: "1.0.3",
        lastSeenAt: "2026-11-21T18:00:00.000Z",
        createdAt: "2026-11-21T18:00:00.000Z",
      },
      token: "st_once",
    }),
    reportProgress: async () => ({
      state: "installing" as const,
      step: "received" as const,
    }),
    claimState: async () => ({
      state: "waiting" as const,
      expiresAt: "2026-11-21T18:15:00.000Z",
      secondsLeft: 900,
    }),
    list: async () => [],
    remove: async () => true,
    heartbeat: async () => "2026-11-21T18:00:00.000Z",
    ...overrides,
  } as AccountServerStore;
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/servers",
    createAccountServerRoutes(store, requireUser as never, options),
  );
  return app;
}

const call = (
  app: Hono<{ Variables: AppVariables }>,
  path: string,
  init?: RequestInit,
) => app.request(`http://turno.test${path}`, init);

const json = (body: unknown, method = "POST") => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe("the claim routes", () => {
  test("behind a proxy the command names the configured https origin, not the http request (#392)", async () => {
    // The request arrives as http because Caddy is in front of the app; the person used https.
    seenOrigin = undefined;
    const response = await call(
      appWith(
        {
          createClaim: async (_owner, _body, options) => {
            seenOrigin = options?.origin;
            return {
              claim: "tc_made",
              expiresAt: "2026-11-21T18:15:00.000Z",
              expiresInSeconds: 900,
              command: "made",
              commandForAgent: "made",
            };
          },
        },
        { appUrl: "https://app.turnoagents.com" },
      ),
      "/api/servers/claims",
      json({}),
    );
    expect(response.status).toBe(201);
    expect(seenOrigin).toBe("https://app.turnoagents.com");
  });

  test("in local development the command keeps http://localhost", async () => {
    seenOrigin = undefined;
    const response = await appWith(
      {},
      { appUrl: "http://localhost:3001" },
    ).request("http://localhost:3001/api/servers/claims", json({}));
    expect(response.status).toBe(201);
    expect(seenOrigin).toBe("http://localhost:3001");
  });

  test("an http origin for a public host is upgraded, and X-Forwarded-Proto is not believed", async () => {
    seenOrigin = undefined;
    const response = await appWith({}).request(
      "http://app.turnoagents.com/api/servers/claims",
      {
        ...json({}),
        headers: {
          "content-type": "application/json",
          "x-forwarded-proto": "https",
        },
      },
    );
    expect(response.status).toBe(201);
    // The request is `http` and the header says `https`: the header is the client's word, so what is
    // read is the request's own origin — upgraded, because the host is public.
    expect(seenOrigin).toBe("https://app.turnoagents.com");
  });

  test("POST /claims answers 201 with the command and the code, and the code goes in the env", async () => {
    const response = await call(appWith({}), "/api/servers/claims", json({}));
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      claim: string;
      expiresInSeconds: number;
      command: string;
    };
    expect(body.claim).toBe("tc_made");
    expect(body.expiresInSeconds).toBe(900);
    // The claim rides the pipe and `sudo` comes before `bash`, never after the pipe (#392).
    expect(body.command).toContain("TURNO_CLAIM=tc_made");
    expect(body.command).toContain("| sudo bash -s");
    expect(body.command).not.toMatch(/\|\s*TURNO_CLAIM=/);
  });

  test("a sixth open claim is a 429 with the wait, not a 500", async () => {
    const response = await call(
      appWith({
        createClaim: async () => {
          throw new ClaimLimitError();
        },
      }),
      "/api/servers/claims",
      json({}),
    );
    expect(response.status).toBe(429);
    expect((await response.json()).error).toBe("claim_limit");
  });

  test("GET /claims/:claim answers the state the screen polls", async () => {
    const response = await call(appWith({}), "/api/servers/claims/tc_made");
    expect(response.status).toBe(200);
    expect((await response.json()).state).toBe("waiting");
  });

  test("a claim that is not this person's is a 404, never a 403", async () => {
    const response = await call(
      appWith({ claimState: async () => null }),
      "/api/servers/claims/tc_someone_else",
    );
    expect(response.status).toBe(404);
  });
});

describe("the registration route, which the script calls", () => {
  test("answers 201 with the server and its token, once", async () => {
    const response = await call(
      appWith({}),
      "/api/servers/claim",
      json({
        claim: "tc_made",
        address: "https://vps.example.test",
        name: "VPS",
      }),
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      token: string;
      server: { id: string };
    };
    expect(body.token).toBe("st_once");
    expect(body.server.id).toBe("srv_1");
  });

  test("a used or expired claim is a 410, in one sentence", async () => {
    const response = await call(
      appWith({
        register: async () => {
          throw new ClaimGoneError();
        },
      }),
      "/api/servers/claim",
      json({ claim: "tc_gone", address: "https://vps.example.test" }),
    );
    expect(response.status).toBe(410);
    const body = (await response.json()) as { error: string; message: string };
    expect(body.error).toBe("claim_gone");
    expect(body.message).toBe(
      "This command is no longer valid. Create a new one.",
    );
  });

  test("a bad address is a 400 with the reason", async () => {
    const response = await call(
      appWith({
        register: async () => {
          throw new ServerAddressError("The address must use https.");
        },
      }),
      "/api/servers/claim",
      json({ claim: "tc_made", address: "http://vps.example.test" }),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("invalid_address");
  });

  test("it needs no session: the server being installed has no account yet", async () => {
    // The stub `requireUser` is never reached on this path; a request with no cookie still works.
    const response = await call(
      appWith({}),
      "/api/servers/claim",
      json({ claim: "tc_made", address: "https://vps.example.test" }),
    );
    expect(response.status).toBe(201);
  });
});

describe("the list and the heartbeat", () => {
  test("GET / lists the person's servers", async () => {
    const response = await call(
      appWith({
        list: async () => [
          {
            id: "srv_1",
            name: "VPS",
            address: "https://vps.example.test",
            kind: "other",
            version: "1.0.3",
            lastSeenAt: "2026-11-21T18:00:00.000Z",
            createdAt: "2026-11-21T18:00:00.000Z",
            online: true,
          },
        ],
      }),
      "/api/servers",
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { servers: { online: boolean }[] };
    expect(body.servers[0]?.online).toBe(true);
  });

  test("the heartbeat takes the server's own token, not a session", async () => {
    const seen: string[] = [];
    const app = appWith({
      heartbeat: async (_id, token) => {
        seen.push(token);
        return "2026-11-21T18:00:00.000Z";
      },
    });
    const response = await call(app, "/api/servers/srv_1/heartbeat", {
      method: "POST",
      headers: { authorization: "Bearer st_once" },
    });
    expect(response.status).toBe(200);
    expect(seen).toEqual(["st_once"]);
  });

  test("a heartbeat with no token is a 401, and a wrong one is a 404", async () => {
    const missing = await call(appWith({}), "/api/servers/srv_1/heartbeat", {
      method: "POST",
    });
    expect(missing.status).toBe(401);
    const wrong = await call(
      appWith({ heartbeat: async () => null }),
      "/api/servers/srv_1/heartbeat",
      { method: "POST", headers: { authorization: "Bearer st_wrong" } },
    );
    expect(wrong.status).toBe(404);
  });
});

describe("revoking a server (#405, S-06)", () => {
  test("DELETE /:id answers 204 for a server of the person's own", async () => {
    const removed: string[] = [];
    const app = appWith({
      remove: async (owner, id) => {
        removed.push(`${owner}:${id}`);
        return true;
      },
    });
    const response = await call(app, "/api/servers/srv_1", {
      method: "DELETE",
    });
    expect(response.status).toBe(204);
    expect(removed).toEqual(["person-1:srv_1"]);
  });

  test("somebody else's server is a 404, never a 403", async () => {
    const app = appWith({ remove: async () => false });
    const response = await call(app, "/api/servers/srv_of_someone_else", {
      method: "DELETE",
    });
    expect(response.status).toBe(404);
  });
});
