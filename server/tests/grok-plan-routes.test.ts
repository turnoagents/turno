import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createGrokAccounts } from "../src/agents/grok-code";
import { createGrokCodeRoutes } from "../src/agents/grok-code-routes";

/*
 * The xAI Plan's own routes, as the screen calls them.
 *
 * What is asserted here is the CONTRACT the app relies on — the shape of a listed account, the
 * prefix the model-accounts list adds, and that one person's session never reaches another's
 * account — not the CLI, which `grok-plan.test.ts` covers against the fake.
 */

const fake = join(import.meta.dir, "fixtures", "fake-grok.ts");
const homes: string[] = [];

afterEach(async () => {
  for (const home of homes.splice(0))
    await rm(home, { recursive: true, force: true });
});

/** A route stack with a fixed caller, so two people are two calls rather than two servers. */
async function routes(mode = "happy") {
  const directory = await mkdtemp(join(tmpdir(), "grok-routes-"));
  homes.push(directory);
  const executable = join(directory, "grok");
  await writeFile(
    executable,
    `#!/bin/sh\nexport FAKE_GROK_MODE=${mode}\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fake)} "$@"\n`,
    { mode: 0o755 },
  );
  const accounts = createGrokAccounts({
    home: join(directory, "data"),
    executable,
    path: process.env.PATH,
    startupMs: 3_000,
    lifetimeMs: 20_000,
    acpMs: 8_000,
  });
  const app = new Hono<{
    Variables: { actor: { id: string; role: "user" } };
  }>();
  let caller = "alice";
  app.use("*", async (c, next) => {
    c.set("actor", { id: caller, role: "user" });
    await next();
  });
  app.route(
    "/api/me/grok",
    createGrokCodeRoutes({
      accounts,
      requireUser: async (_c, next) => {
        await next();
        return undefined;
      },
    }),
  );
  return {
    app,
    accounts,
    as: (person: string) => {
      caller = person;
    },
  };
}

const idPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("the xAI Plan routes", () => {
  test("a created account has the id shape the screen and the list expect", async () => {
    const { app } = await routes();
    const response = await app.request("/api/me/grok", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "Grok Pessoal" }),
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { account: { id: string } };
    expect(body.account.id).toMatch(idPattern);
  });

  test("a name that is not a name is refused with a sentence", async () => {
    const { app } = await routes();
    const response = await app.request("/api/me/grok", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "" }),
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string; message: string };
    expect(body.error).toBe("invalid_request");
    expect(body.message).toContain("nome");
  });

  test("the sign-in answers the page and the code the CLI printed", async () => {
    const { app } = await routes();
    const created = (await (
      await app.request("/api/me/grok", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "Grok" }),
      })
    ).json()) as { account: { id: string } };

    const opened = await app.request(
      `/api/me/grok/${created.account.id}/login`,
      { method: "POST" },
    );
    expect(opened.status).toBe(202);
    const body = (await opened.json()) as {
      login: { url: string; userCode: string; status: string };
    };
    expect(body.login.url).toContain("accounts.x.ai");
    expect(body.login.userCode).toBe("FAKE-GROK-1234");
    expect(body.login.status).toBe("authorize");
  });

  test("another person's account is a 404, and removing it changes nothing", async () => {
    const { app, accounts, as } = await routes();
    const created = (await (
      await app.request("/api/me/grok", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "Grok da Alice" }),
      })
    ).json()) as { account: { id: string } };

    as("bob");
    const listed = await app.request("/api/me/grok");
    const bobSees = (await listed.json()) as { accounts: unknown[] };
    expect(bobSees.accounts).toEqual([]);
    const removed = await app.request(`/api/me/grok/${created.account.id}`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(404);
    const stolen = await app.request(
      `/api/me/grok/${created.account.id}/usage`,
    );
    expect(stolen.status).toBe(404);

    // And it is still Alice's.
    as("alice");
    const stillThere = (await (await app.request("/api/me/grok")).json()) as {
      accounts: Array<{ id: string }>;
    };
    expect(stillThere.accounts.map((account) => account.id)).toContain(
      created.account.id,
    );
    expect(await accounts.list("alice")).toMatchObject({ installed: true });
  });

  test("an account that is not connected reports usage as unavailable, not as 0%", async () => {
    const { app } = await routes();
    const created = (await (
      await app.request("/api/me/grok", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "Grok" }),
      })
    ).json()) as { account: { id: string } };
    const response = await app.request(
      `/api/me/grok/${created.account.id}/usage`,
    );
    const body = (await response.json()) as {
      usage: { windows: unknown[]; unavailableReason: string };
    };
    expect(body.usage.windows).toEqual([]);
    expect(body.usage.unavailableReason).toBe("not_connected");
  });

  test("without the CLI, the list says so and a login is refused with the install sentence", async () => {
    const directory = await mkdtemp(join(tmpdir(), "grok-routes-"));
    homes.push(directory);
    const accounts = createGrokAccounts({
      home: join(directory, "data"),
      executable: "",
    });
    const app = new Hono<{
      Variables: { actor: { id: string; role: "user" } };
    }>();
    app.use("*", async (c, next) => {
      c.set("actor", { id: "alice", role: "user" });
      await next();
    });
    app.route(
      "/api/me/grok",
      createGrokCodeRoutes({
        accounts,
        requireUser: async (_c, next) => {
          await next();
          return undefined;
        },
      }),
    );
    const listed = (await (await app.request("/api/me/grok")).json()) as {
      installed: boolean;
    };
    expect(listed.installed).toBe(false);
    const created = (await (
      await app.request("/api/me/grok", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "Grok" }),
      })
    ).json()) as { account: { id: string } };
    const opened = await app.request(
      `/api/me/grok/${created.account.id}/login`,
      { method: "POST" },
    );
    expect(opened.status).toBe(502);
    const body = (await opened.json()) as { error: string; message: string };
    expect(body.error).toBe("grok_not_installed");
    expect(body.message).toContain("Instale");
  });
});
