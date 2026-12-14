import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createProviderCatalogue } from "../src/model-accounts/provider-catalogue";
import { createModelAccountsRoutes } from "../src/model-accounts/routes";

/**
 * #415 — `GET /api/me/model-accounts/providers` spawns the helper once, not once per open.
 *
 * The measured cost in production was 3169 ms, of which 2957 ms was this route: it starts the
 * Hermes helper as a subprocess to read a table fixed by the image. These tests go through the ROUTE
 * rather than the cache alone, so a future refactor that stops using the cache is caught here.
 */

type Deps = Parameters<typeof createModelAccountsRoutes>[0];

const PROVIDERS = {
  providers: [
    {
      id: "openai",
      label: "OpenAI",
      keyUrl: "https://platform.openai.com/keys",
    },
    {
      id: "anthropic",
      label: "Anthropic",
      keyUrl: "https://console.anthropic.com/keys",
    },
  ],
};

function appWith(invoke: NonNullable<Deps["providerCatalogue"]>) {
  const routes = createModelAccountsRoutes({
    pool: { invoke: async () => PROVIDERS } as never,
    store: {
      list: async () => [],
      strategies: async () => new Map(),
    } as never,
    requireUser: async (_context, next) => next(),
    company: false,
    personalEnabled: () => true,
    subscriptions: () => true,
    providerCatalogue: invoke,
  } as Deps);
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    context.set("actor", { id: "person-1", role: "user" } as never);
    await next();
  });
  app.route("/api/me/model-accounts", routes);
  return app;
}

describe("opening Settings → AI twice", () => {
  test("the second call to /providers does not spawn the helper again", async () => {
    let spawns = 0;
    const catalogue = createProviderCatalogue({
      invoke: async () => {
        spawns += 1;
        return PROVIDERS;
      },
    });
    const app = appWith(catalogue);

    const first = await app.request(
      "http://turno.test/api/me/model-accounts/providers",
    );
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { providers: unknown[] };

    const second = await app.request(
      "http://turno.test/api/me/model-accounts/providers",
    );
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { providers: unknown[] };

    // Same answer…
    expect(secondBody).toEqual(firstBody);
    expect(firstBody.providers.length).toBeGreaterThan(0);
    // …and one spawn for both opens. This is the whole of #415.
    expect(spawns).toBe(1);
  });

  test("a helper that fails answers 502 and is tried again on the next open", async () => {
    let attempts = 0;
    const catalogue = createProviderCatalogue({
      invoke: async () => {
        attempts += 1;
        // First open fails the way a missing runtime does; the second one works.
        if (attempts === 1) throw new Error("hermes_timeout");
        return PROVIDERS;
      },
    });
    const app = appWith(catalogue);

    const failed = await app.request(
      "http://turno.test/api/me/model-accounts/providers",
    );
    expect(failed.status).toBe(502);
    expect((await failed.json()).error).toBe("providers_unavailable");

    // NOT cached: the person presses "try again" and the screen recovers without a restart.
    const recovered = await app.request(
      "http://turno.test/api/me/model-accounts/providers",
    );
    expect(recovered.status).toBe(200);
    expect(attempts).toBe(2);
  });
});
