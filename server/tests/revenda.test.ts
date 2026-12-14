import { expect, test } from "bun:test";
import { join } from "node:path";
import { decideAction } from "../src/approvals/policy";
import {
  type ApprovalGate,
  ApprovalNeedsConversationError,
  ApprovalRefusedError,
} from "../src/approvals/types";
import { createVerticals } from "../src/verticals";
import {
  inactiveLeads,
  LIST_TOOL_REF,
  loadLeads,
  REGISTER_TOOL_REF,
} from "../src/verticals/revenda";
import type {
  VerticalFollowupInput,
  VerticalFollowupRecord,
  VerticalFollowupStore,
} from "../src/verticals/types";

const packageDirectory = join(import.meta.dir, "../../examples/revenda");
const now = new Date("2026-11-11T12:00:00Z");
const botId = "revenda-followup";

function memoryStore(): VerticalFollowupStore & {
  rows: VerticalFollowupRecord[];
} {
  const rows: VerticalFollowupRecord[] = [];
  return {
    rows,
    async record(input: VerticalFollowupInput) {
      rows.push({
        ...input,
        id: `followup-${rows.length + 1}`,
        approvedByName: input.approvedBy ? "Decider" : null,
        approvedAt: now.toISOString(),
      });
    },
    async lastFor(verticalId: string, leadIds: readonly string[]) {
      const newest = new Map<string, VerticalFollowupRecord>();
      for (const row of [...rows].reverse()) {
        if (row.verticalId !== verticalId) continue;
        if (!leadIds.includes(row.leadId)) continue;
        if (!newest.has(row.leadId)) newest.set(row.leadId, row);
      }
      return newest;
    },
    async list(verticalId: string) {
      return rows.filter((row) => row.verticalId === verticalId);
    },
  };
}

function registry(store = memoryStore()) {
  return {
    store,
    verticals: createVerticals({
      followups: store,
      packageDirectory,
      now: () => now,
    }),
  };
}

test("the fixture has eight inactive leads and one recent one", () => {
  const leads = loadLeads(packageDirectory);
  expect(leads).toHaveLength(9);
  const inactive = inactiveLeads(leads, now);
  expect(inactive).toHaveLength(8);
  expect(inactive.map((lead) => lead.id)).not.toContain("L-009");
  expect(inactive[0]?.daysSinceContact).toBeGreaterThanOrEqual(
    inactive[1]?.daysSinceContact ?? 0,
  );
});

test("the list tool answers with the inactive leads and only for this Bot", async () => {
  const { verticals } = registry();
  const gate: ApprovalGate = async () => undefined;
  const input = {
    actorId: "person-1",
    approvalGate: gate,
    decidedBy: () => undefined,
  };
  const tools = verticals.toolsFor({ ...input, botId });
  expect(tools.map((tool) => tool.name)).toEqual([
    "list_inactive_leads",
    "register_followup",
  ]);
  const listed = JSON.parse(await tools[0]!.execute({})) as {
    count: number;
    leads: { id: string }[];
  };
  expect(listed.count).toBe(8);
  expect(listed.leads.some((lead) => lead.id === "L-009")).toBe(false);
  expect(verticals.toolsFor({ ...input, botId: "another-bot" })).toEqual([]);
});

test("registering without an approval is refused and writes nothing", async () => {
  const { verticals, store } = registry();
  const tools = verticals.toolsFor({
    botId,
    actorId: "person-1",
    approvalGate: async () => {
      throw new ApprovalNeedsConversationError();
    },
    decidedBy: () => undefined,
  });
  const register = tools.find((tool) => tool.name === "register_followup")!;
  const answer = await register.execute({
    leadId: "L-001",
    message: "Olá, podemos conversar?",
  });
  expect(answer).toContain("not recorded");
  expect(store.rows).toEqual([]);
});

test("a denied action leaves no follow-up", async () => {
  const { verticals, store } = registry();
  const tools = verticals.toolsFor({
    botId,
    actorId: "person-1",
    approvalGate: async () => {
      throw new ApprovalRefusedError("The person denied it.");
    },
    decidedBy: () => undefined,
  });
  const register = tools.find((tool) => tool.name === "register_followup")!;
  const answer = await register.execute({
    leadId: "L-001",
    message: "Olá, podemos conversar?",
  });
  expect(answer).toContain("denied");
  expect(store.rows).toEqual([]);
});

test("an approved action records the decider, not the requester", async () => {
  const { verticals, store } = registry();
  const tools = verticals.toolsFor({
    botId,
    actorId: "requester",
    approvalGate: async () => ({
      decidedBy: "permit-decider",
      complete: async () => undefined,
    }),
    decidedBy: () => "authority-decider",
  });
  const register = tools.find((tool) => tool.name === "register_followup")!;
  const answer = await register.execute({
    leadId: "L-001",
    message: "Olá, podemos conversar esta semana?",
  });
  expect(answer).toContain("approved for sending");
  expect(store.rows[0]).toMatchObject({
    leadId: "L-001",
    leadName: "Ana Ribeiro",
    message: "Olá, podemos conversar esta semana?",
    status: "approved_for_send",
    approvedBy: "permit-decider",
  });
});

test("the execution authority's decider is recorded when no live permit names one", async () => {
  const { verticals, store } = registry();
  const tools = verticals.toolsFor({
    botId,
    actorId: "requester",
    approvalGate: async () => undefined,
    decidedBy: () => "authority-decider",
  });
  const register = tools.find((tool) => tool.name === "register_followup")!;
  await register.execute({ leadId: "L-002", message: "Olá" });
  expect(store.rows[0]?.approvedBy).toBe("authority-decider");
});

test("the approved-action executor refuses a direct write with no approval", async () => {
  const { verticals, store } = registry();
  const result = await verticals.executeApproval({
    ref: REGISTER_TOOL_REF,
    args: { leadId: "L-001", message: "Olá" },
    botId,
    actorId: "person-1",
    approvalGate: async () => {
      throw new ApprovalNeedsConversationError();
    },
    decidedBy: "decider",
  });
  expect(result?.text).toContain("not recorded");
  expect(store.rows).toEqual([]);
});

test("a saved allow rule cannot bypass the tool's own approval", async () => {
  const outcome = await decideAction({
    candidate: {
      actorId: "person-1",
      botId,
      toolRef: REGISTER_TOOL_REF,
      effect: "send",
      scope: "Ana Ribeiro",
      args: { leadId: "L-001", message: "Olá" },
      requiresApproval: true,
    },
    team: [],
    personal: [
      {
        id: "rule-1",
        ownerUserId: "person-1",
        botId: "*",
        toolRef: "*",
        effect: "*",
        scope: "*",
        behaviour: "allow",
      },
    ],
    customRulesEnabled: true,
    autoReview: false,
    askBeforeChanges: false,
  });
  expect(outcome.behaviour).toBe("ask");
  expect(outcome.kind).toBe("sending");
});

test("the leads read shows every lead, its age, and the newest decider", async () => {
  const { verticals, store } = registry();
  await store.record({
    verticalId: "revenda",
    leadId: "L-001",
    leadName: "Ana Ribeiro",
    vehicle: "Hatch compacto 2021",
    message: "Primeira mensagem",
    status: "approved_for_send",
    approvedBy: "decider",
  });
  await store.record({
    verticalId: "revenda",
    leadId: "L-001",
    leadName: "Ana Ribeiro",
    vehicle: "Hatch compacto 2021",
    message: "Mensagem mais nova",
    status: "approved_for_send",
    approvedBy: "decider",
  });
  const view = await verticals.read("revenda");
  expect(view?.vertical).toBe("revenda");
  expect(view?.leads).toHaveLength(9);
  const ana = view?.leads.find((lead) => lead.id === "L-001");
  const bruno = view?.leads.find((lead) => lead.id === "L-002");
  expect(ana).toMatchObject({
    daysSinceContact: 71,
    inactive: true,
    lastFollowup: {
      message: "Mensagem mais nova",
      approvedBy: "decider",
      approvedByName: "Decider",
    },
  });
  expect(bruno?.lastFollowup).toBeNull();
  expect(view?.leads.find((lead) => lead.id === "L-009")?.inactive).toBe(false);
});

test("an unknown vertical has no leads view", async () => {
  const { verticals } = registry();
  expect(await verticals.read("not-a-vertical")).toBeNull();
});

test("another vertical's Bot cannot execute the revenda action by ref", async () => {
  const { verticals, store } = registry();
  expect(
    await verticals.executeApproval({
      ref: REGISTER_TOOL_REF,
      args: { leadId: "L-001", message: "Olá" },
      botId: "another-bot",
      actorId: "person-1",
      approvalGate: async () => undefined,
      decidedBy: "decider",
    }),
  ).toBeNull();
  expect(store.rows).toEqual([]);
});

test("a tool ref is not owned by a vertical that does not prefix it", async () => {
  const { verticals } = registry();
  expect(
    await verticals.executeApproval({
      ref: "other/register",
      args: {},
      botId,
      actorId: "person-1",
      approvalGate: async () => undefined,
      decidedBy: "decider",
    }),
  ).toBeNull();
});

test("the list tool ref is exported for the read route vocabulary", () => {
  expect(LIST_TOOL_REF).toBe("revenda/list_inactive_leads");
  expect(REGISTER_TOOL_REF).toBe("revenda/register_followup");
});
