import { expect, test } from "bun:test";
import { defaultAgentProfile } from "@/lib/agents/default-agent";
import type { AgentProfile } from "@/lib/agents/queries";

function agent(
  overrides: Partial<AgentProfile> & { id: string },
): AgentProfile {
  return {
    name: overrides.id,
    title: "",
    roleDescription: "",
    avatarSeed: overrides.id,
    visibility: "private",
    endpoint: null,
    builtIn: false,
    hasAuth: false,
    hasCallbackToken: false,
    hidden: false,
    pinned: false,
    systemOwned: false,
    canManage: true,
    mine: true,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    ...overrides,
  };
}

test("the guide leads even when it is not first, not picked and not public", () => {
  const other = agent({ id: "other", visibility: "public" });
  const picked = agent({ id: "picked-harness", visibility: "public" });
  const guide = agent({ id: "turno", guide: true });
  expect(defaultAgentProfile([other, picked, guide])?.id).toBe("turno");
  // The fallback argument is only a fallback: the marker wins over it too.
  expect(defaultAgentProfile([other, picked, guide], other)?.id).toBe("turno");
});

test("without the guide the old choice stays: picked harness, public, first", () => {
  const other = agent({ id: "other", visibility: "public" });
  const picked = agent({ id: "picked-harness", visibility: "private" });
  expect(defaultAgentProfile([other, picked])?.id).toBe("picked-harness");
  // A guide that was deleted is absent from the list, so this is the same path.
  expect(defaultAgentProfile([other], other)?.id).toBe("other");
  expect(defaultAgentProfile([other])?.id).toBe("other");
  expect(defaultAgentProfile(undefined, other)?.id).toBe("other");
});
