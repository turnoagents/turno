import { expect, test } from "bun:test";
import { withHermesRosterHooks } from "../src/agents/hermes-roster-hooks";
import type { AgentProfileStore } from "../src/agents/profile-store";

function fakeStore(calls: string[]) {
  return {
    list: async () => [],
    async create(_actor: unknown, input: { name: string }) {
      calls.push(`create:${input.name}`);
      return { id: "agent-new" };
    },
    async duplicate(_actor: unknown, id: string) {
      calls.push(`duplicate:${id}`);
      return { id: "agent-copy" };
    },
    async softDelete(_actor: unknown, id: string) {
      calls.push(`softDelete:${id}`);
    },
  } as unknown as AgentProfileStore;
}

test("a created or duplicated Bot gets its profile after the store commits", async () => {
  const calls: string[] = [];
  const store = withHermesRosterHooks(fakeStore(calls), {
    ensure: async (id) => {
      calls.push(`ensure:${id}`);
    },
    remove: async (id) => {
      calls.push(`remove:${id}`);
    },
  });
  const created = await store.create({} as never, { name: "Ana" } as never);
  expect(created).toEqual({ id: "agent-new" });
  await store.duplicate({} as never, "agent-new");
  await store.softDelete({} as never, "agent-copy");
  expect(calls).toEqual([
    "create:Ana",
    "ensure:agent-new",
    "duplicate:agent-new",
    "ensure:agent-copy",
    "softDelete:agent-copy",
    "remove:agent-copy",
  ]);
});

test("a failing hook is logged and does not fail the request", async () => {
  const logs: Record<string, unknown>[] = [];
  const store = withHermesRosterHooks(fakeStore([]), {
    ensure: async () => {
      throw new Error("disk full");
    },
    remove: async () => {},
    log: (line) => logs.push(line),
  });
  const created = await store.create({} as never, { name: "Ana" } as never);
  expect(created).toEqual({ id: "agent-new" });
  expect(logs).toEqual([
    {
      type: "hermes-profile-ensure-failed",
      agentId: "agent-new",
      error: "disk full",
    },
  ]);
});
