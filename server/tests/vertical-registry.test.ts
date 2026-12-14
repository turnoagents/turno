import { expect, test } from "bun:test";
import { join } from "node:path";
import { createVerticals } from "../src/verticals";
import type { VerticalFollowupStore } from "../src/verticals/types";

const genericPackage = join(import.meta.dir, "../../examples/empresa");
const revendaPackage = join(import.meta.dir, "../../examples/revenda");
const now = new Date("2026-11-11T12:00:00Z");

function emptyStore(): VerticalFollowupStore {
  return {
    async record() {},
    async lastFor() {
      return new Map();
    },
    async list() {
      return [];
    },
  };
}

function input(botId: string) {
  return {
    botId,
    actorId: "person-1",
    approvalGate: async () => undefined,
    decidedBy: () => undefined,
  };
}

test("the generic package has no vertical tools and no vertical read", async () => {
  const verticals = createVerticals({
    followups: emptyStore(),
    packageDirectory: genericPackage,
    now: () => now,
  });

  expect(verticals.toolsFor(input("assistente"))).toEqual([]);
  // Even a Bot named like the revenda Bot gets nothing: the package carries no vertical.
  expect(verticals.toolsFor(input("revenda-followup"))).toEqual([]);
  expect(await verticals.read("revenda")).toBeNull();
  expect(
    await verticals.executeApproval({
      ref: "revenda/register_followup",
      args: { leadId: "L-001", message: "Olá" },
      ...input("revenda-followup"),
    }),
  ).toBeNull();
});

test("the revenda package adds its two tools only to its own Bot", async () => {
  const verticals = createVerticals({
    followups: emptyStore(),
    packageDirectory: revendaPackage,
    now: () => now,
  });

  expect(
    verticals.toolsFor(input("revenda-followup")).map((tool) => tool.name),
  ).toEqual(["list_inactive_leads", "register_followup"]);
  expect(verticals.toolsFor(input("assistente"))).toEqual([]);

  const view = await verticals.read("revenda");
  expect(view?.vertical).toBe("revenda");
  expect(view?.leads).toHaveLength(9);
});
