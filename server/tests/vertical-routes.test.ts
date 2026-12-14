import { expect, test } from "bun:test";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type { Verticals } from "../src/verticals";
import { createVerticalRoutes } from "../src/verticals/routes";
import type { VerticalLeadsView } from "../src/verticals/types";

const view: VerticalLeadsView = {
  vertical: "revenda",
  generatedAt: "2026-11-11T12:00:00.000Z",
  leads: [
    {
      id: "L-001",
      name: "Ana Ribeiro",
      vehicle: "Hatch compacto 2021",
      channel: "WhatsApp",
      lastContactAt: "2026-09-01",
      daysSinceContact: 71,
      inactive: true,
      lastFollowup: {
        message: "Olá",
        approvedBy: "person-1",
        approvedByName: "Demo Revenda",
        approvedAt: "2026-11-11T12:00:00.000Z",
      },
    },
    {
      id: "L-002",
      name: "Bruno Carvalho",
      vehicle: "SUV compacto 2022",
      channel: "telefone",
      lastContactAt: "2026-09-18",
      daysSinceContact: 54,
      inactive: true,
      lastFollowup: null,
    },
  ],
};

function appFor(verticals: Verticals, allow: boolean) {
  const requireUser = (async (context, next) => {
    if (!allow) return context.json({ error: "Authentication required." }, 401);
    context.set("actor", {
      id: "person-1",
      email: "demo@revenda.local",
      role: "admin",
    });
    await next();
  }) as MiddlewareHandler<{ Variables: AppVariables }>;
  return new Hono().route(
    "/api/verticals",
    createVerticalRoutes(verticals, requireUser),
  );
}

function fakeVerticals(read: Verticals["read"]): Verticals {
  return {
    followups: {} as never,
    toolsFor: () => [],
    executeApproval: async () => null,
    read,
  };
}

test("the leads route refuses an unauthenticated caller", async () => {
  const app = appFor(
    fakeVerticals(async () => view),
    false,
  );
  const response = await app.request(
    "http://openbot.test/api/verticals/revenda/leads",
  );
  expect(response.status).toBe(401);
});

test("the leads route returns leads with and without a follow-up", async () => {
  const app = appFor(
    fakeVerticals(async () => view),
    true,
  );
  const response = await app.request(
    "http://openbot.test/api/verticals/revenda/leads",
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as VerticalLeadsView;
  expect(body.vertical).toBe("revenda");
  expect(body.leads[0]?.lastFollowup?.approvedByName).toBe("Demo Revenda");
  expect(body.leads[1]?.lastFollowup).toBeNull();
});

test("an unknown vertical is a 404", async () => {
  const app = appFor(
    fakeVerticals(async (verticalId) =>
      verticalId === "revenda" ? view : null,
    ),
    true,
  );
  const response = await app.request(
    "http://openbot.test/api/verticals/not-a-vertical/leads",
  );
  expect(response.status).toBe(404);
});
