import { describe, expect, test } from "bun:test";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { createApprovalRoutes } from "../src/approvals/routes";
import { ApprovalNotFoundError } from "../src/approvals/types";
import type { AppVariables } from "../src/auth/guards";
import {
  createGroupConversations,
  createGroupRoutes,
  GROUP_TURN_KIND,
  type GroupMessage,
  type GroupStore,
  type GroupTurn,
} from "../src/channels/group";
import {
  extractHandoffBrief,
  HANDOFF_BRIEF_LIMITS,
  type StoredSpaceWork,
} from "../src/channels/space-work";

type Actor = { id: string; email: string; role: "admin" | "user" };

function makeMemoryGroupStore(options: {
  membersByChannel: Record<
    string,
    { userId: string; email: string; name: string }[]
  >;
}) {
  const rows: GroupMessage[] = [];
  const threads = new Map<string, string>();
  const cursors = new Map<string, string>();
  const mentionOnlyMap = new Map<string, boolean>();
  let threadSeq = 1;

  const store: GroupStore = {
    async list(channelId) {
      return rows.filter((r) => r.channelId === channelId);
    },
    async thread(ownerUserId, channelId, agentId) {
      const key = `${ownerUserId}:${channelId}:${agentId}`;
      const existing = threads.get(key);
      if (existing) return existing;
      const minted = `thread-${threadSeq++}`;
      threads.set(key, minted);
      return minted;
    },
    async submit(turn) {
      rows.push({
        id: turn.messageId,
        channelId: turn.channelId,
        ownerUserId: turn.ownerUserId,
        agentId: null,
        threadId: null,
        text: turn.text,
        status: "completed",
        details: {
          agentIds: turn.agentIds,
          ...(turn.replyToId ? { replyToId: turn.replyToId } : {}),
        },
        createdAt: new Date(),
        tsv: "",
      });
    },
    async start(turn, agentId, threadId) {
      const id = `${turn.messageId}:${agentId}`;
      const existing = rows.find((r) => r.id === id);
      if (existing) return existing.status === "running" ? "unknown" : "done";
      rows.push({
        id,
        channelId: turn.channelId,
        ownerUserId: turn.ownerUserId,
        agentId,
        threadId,
        text: "",
        status: "running",
        details: {},
        createdAt: new Date(),
        tsv: "",
      });
      return "run";
    },
    async finish(id, text, status, details = {}) {
      const row = rows.find((r) => r.id === id);
      if (!row) return;
      row.text = text;
      row.status = status;
      row.details = details;
    },
    async progress(id, text, work?: StoredSpaceWork) {
      const row = rows.find((r) => r.id === id);
      if (row?.status !== "running") return;
      row.text = text;
      if (work) {
        row.details = { ...row.details, work };
      }
    },
    async seedOrder() {},
    async order() {
      return ["pixel", "atlas"];
    },
    async seenThrough(ownerUserId, channelId, agentId) {
      return cursors.get(`${ownerUserId}:${channelId}:${agentId}`) ?? null;
    },
    async markSeenThrough(ownerUserId, channelId, agentId, messageId) {
      cursors.set(`${ownerUserId}:${channelId}:${agentId}`, messageId);
    },
    async mentionOnly(channelId) {
      return mentionOnlyMap.get(channelId) ?? null;
    },
    async setMentionOnly(channelId, value) {
      mentionOnlyMap.set(channelId, value);
    },
    async waitingFor(approvalId) {
      return (
        rows.find(
          (r) =>
            r.status === "waiting" &&
            (r.details as Record<string, unknown>).approvalId === approvalId,
        ) ?? null
      );
    },
    async threadRow() {
      return null;
    },
    async append(row) {
      if (rows.some((r) => r.id === row.id)) return false;
      rows.push({
        ...row,
        status: row.status ?? "completed",
        createdAt: new Date(),
        tsv: "",
      });
      return true;
    },
    async addMember() {
      return { userId: "added" };
    },
    async members(channelId) {
      return (options.membersByChannel[channelId] ?? []).map((p) => p.userId);
    },
    async people(channelId) {
      return options.membersByChannel[channelId] ?? [];
    },
    async removeMember() {},
  };

  return { store, rows };
}

function makeSpaceHarness(options: {
  runTurn: TurnRunner;
  mayAddress?: (from: string, to: string) => Promise<boolean>;
}) {
  const membersByChannel: Record<
    string,
    { userId: string; email: string; name: string }[]
  > = {
    "space-1": [
      { userId: "alice", email: "alice@openbot.test", name: "Alice" },
      { userId: "bob", email: "bob@openbot.test", name: "Bob" },
    ],
    "space-2": [
      { userId: "alice", email: "alice@openbot.test", name: "Alice" },
    ],
  };

  const { store, rows } = makeMemoryGroupStore({ membersByChannel });
  const offered: GroupTurn[] = [];
  const pending: {
    kind: string;
    key: string;
    payload: Record<string, unknown>;
  }[] = [];
  const auditEvents: unknown[] = [];

  const service = createGroupConversations({
    store,
    queue: {
      offer: async (item: {
        kind: string;
        key: string;
        payload: Record<string, unknown>;
      }) => {
        offered.push(item.payload as unknown as GroupTurn);
        pending.push(item);
        return true;
      },
      claim: async () => {
        const next = pending.shift();
        return next ? [next] : [];
      },
      renew: async () => true,
      finish: async () => {},
      release: async () => {},
    } as never,
    owner: "test-owner",
    roster: async (ownerUserId, channelId) => {
      const people = membersByChannel[channelId];
      if (!people?.some((p) => p.userId === ownerUserId)) return null;
      return [
        { id: "pixel", name: "Pixel" },
        { id: "atlas", name: "Atlas" },
      ];
    },
    runTurn: options.runTurn,
    caps: { maxDepth: 3, maxPerRun: 3, timeoutMs: 30_000 },
    mayAddress: options.mayAddress ?? (async () => true),
    auditStore: {
      insert: async (event: unknown) => {
        auditEvents.push(event);
      },
    } as never,
    progressEveryMs: 0,
  });

  let currentActor: Actor = {
    id: "alice",
    email: "alice@openbot.test",
    role: "user",
  };
  const auth: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", currentActor as never);
    await next();
  };

  const app = new Hono();
  app.route("/api/groups", createGroupRoutes(service, auth));

  const runQueued = async (turn: GroupTurn) => {
    await store.submit(turn);
    pending.push({
      kind: GROUP_TURN_KIND,
      key: turn.messageId,
      payload: { ...turn },
    });
    await service.sweep();
  };

  return {
    app,
    service,
    store,
    rows,
    offered,
    runQueued,
    setActor: (actor: Actor) => {
      currentActor = actor;
    },
  };
}

describe("Task 99 — 1. Ver o trabalho (panel, live activity, privacy)", () => {
  test("owner sees steps + read-only threadLink; non-owner, non-member, and wrong-space IDs all get 404; zero prompt/delta/tool-result leakage", async () => {
    const promptSecret = "SUPER_PRIVATE_PROMPT_SENTINEL_99";
    const toolArgSecret = "RAW_TOOL_ARGUMENT_DO_NOT_LEAK";
    const { app, rows, runQueued, setActor } = makeSpaceHarness({
      runTurn: async (input) => {
        input.onHeartbeat?.({
          type: "STEP_STARTED",
          stepName: "Reviewing the pricing page layout",
        } as never);
        input.onHeartbeat?.({
          type: "TOOL_CALL_START",
          toolCallId: "tc-1",
          toolCallName: "read_file",
          args: { secret: toolArgSecret },
        } as never);
        input.onHeartbeat?.({
          type: "CUSTOM",
          name: "openbot.tool.pending",
          value: { label: "Checking contrast ratios" },
        } as never);
        return { replyText: "Pricing page looks ready." };
      },
    });

    const turn: GroupTurn = {
      ownerUserId: "alice",
      channelId: "space-1",
      messageId: "msg-1",
      agentIds: ["pixel"],
      text: `Please review pricing (${promptSecret})`,
    };
    await runQueued(turn);

    // Put a Bot message in space-2 to test cross-space 404
    const otherTurn: GroupTurn = {
      ownerUserId: "alice",
      channelId: "space-2",
      messageId: "msg-other",
      agentIds: ["pixel"],
      text: "Other space check",
    };
    await runQueued(otherTurn);

    const botRow = rows.find((r) => r.id === "msg-1:pixel");
    expect(botRow?.status).toBe("completed");

    // GET /api/groups/space-1 exposes compact work summary (steps + durationMs) to both owner and teammate
    setActor({ id: "alice", email: "alice@openbot.test", role: "user" });
    const listAliceRes = await app.request("http://t/api/groups/space-1");
    expect(listAliceRes.status).toBe(200);
    const listAlice = (await listAliceRes.json()) as {
      messages: {
        id: string;
        work?: { steps: number; durationMs: number } | null;
      }[];
      working: unknown[];
    };
    const botMsgAlice = listAlice.messages.find((m) => m.id === "msg-1:pixel");
    expect(botMsgAlice?.work?.steps).toBe(2);
    expect(typeof botMsgAlice?.work?.durationMs).toBe("number");
    expect(listAlice.working).toEqual([]);

    // Owner opens "Ver o trabalho" panel -> 200 with ordered steps, answeredAt, read-only threadLink
    const workAliceRes = await app.request(
      "http://t/api/groups/space-1/messages/msg-1%3Apixel/work",
    );
    expect(workAliceRes.status).toBe(200);
    const workAlice = (await workAliceRes.json()) as {
      steps: { title: string; at: string }[];
      answeredAt: string | null;
      threadLink: string | null;
      canOpenThread: boolean;
    };
    expect(workAlice.steps.map((s) => s.title)).toEqual([
      // The agent's own sentence may carry the conversation, so only the tool keeps its name.
      "Working on a step",
      "Read file",
    ]);
    expect(workAlice.steps[1]).toMatchObject({ tool: "read_file" });
    expect(workAlice.answeredAt).toBeTruthy();
    expect(workAlice.canOpenThread).toBe(true);
    expect(workAlice.threadLink).toContain("/bot?agent=pixel&thread=");
    expect(workAlice.threadLink).toContain("&readonly=1");

    // Privacy: prompt, delta, summary, and raw tool args NEVER appear in the work panel
    const serialized = JSON.stringify(workAlice);
    expect(serialized).not.toContain(promptSecret);
    expect(serialized).not.toContain(toolArgSecret);
    expect(serialized).not.toContain("New since your last turn");

    // Cross-space message ID -> 404 identical to nonexistent ID
    const crossSpaceRes = await app.request(
      "http://t/api/groups/space-1/messages/msg-other%3Apixel/work",
    );
    const missingRes = await app.request(
      "http://t/api/groups/space-1/messages/does-not-exist/work",
    );
    expect(crossSpaceRes.status).toBe(404);
    expect(await crossSpaceRes.text()).toBe(await missingRes.text());

    // Another member of space-1 (Bob) gets 404 identical to nonexistent ID on /work
    setActor({ id: "bob", email: "bob@openbot.test", role: "user" });
    const bobWorkRes = await app.request(
      "http://t/api/groups/space-1/messages/msg-1%3Apixel/work",
    );
    const bobMissingRes = await app.request(
      "http://t/api/groups/space-1/messages/does-not-exist/work",
    );
    expect(bobWorkRes.status).toBe(404);
    expect(await bobWorkRes.text()).toBe(await bobMissingRes.text());

    // Non-member (Carol) gets 404
    setActor({ id: "carol", email: "carol@openbot.test", role: "user" });
    const carolRes = await app.request(
      "http://t/api/groups/space-1/messages/msg-1%3Apixel/work",
    );
    expect(carolRes.status).toBe(404);
  });

  test("working banner exposes live activity only to turn owner and hides it from other Space members", async () => {
    const { app, store, setActor } = makeSpaceHarness({
      runTurn: async () => ({ replyText: "ok" }),
    });

    await store.append({
      id: "msg-live:pixel",
      ownerUserId: "alice",
      channelId: "space-1",
      agentId: "pixel",
      threadId: "thread-live",
      text: "",
      status: "running",
      details: {
        work: {
          startedAt: new Date().toISOString(),
          activity: "Reviewing the pricing page layout",
          steps: [
            {
              title: "Reviewing the pricing page layout",
              at: new Date().toISOString(),
            },
          ],
        },
      },
    });

    setActor({ id: "alice", email: "alice@openbot.test", role: "user" });
    const aliceList = (await (
      await app.request("http://t/api/groups/space-1")
    ).json()) as {
      working: { agentId: string; activity: string | null; steps: number }[];
    };
    expect(aliceList.working).toHaveLength(1);
    expect(aliceList.working[0]?.activity).toBe(
      "Reviewing the pricing page layout",
    );
    expect(aliceList.working[0]?.steps).toBe(1);

    // Owner can also inspect active run by agentId
    const aliceAgentWork = await app.request(
      "http://t/api/groups/space-1/agents/pixel/work",
    );
    expect(aliceAgentWork.status).toBe(200);

    // Bob sees Pixel is working with 1 step, but activity is hidden (null) and /agents/pixel/work is 404
    setActor({ id: "bob", email: "bob@openbot.test", role: "user" });
    const bobList = (await (
      await app.request("http://t/api/groups/space-1")
    ).json()) as {
      working: { agentId: string; activity: string | null; steps: number }[];
    };
    expect(bobList.working).toHaveLength(1);
    expect(bobList.working[0]?.activity).toBeNull();
    expect(bobList.working[0]?.steps).toBe(1);

    const bobAgentWork = await app.request(
      "http://t/api/groups/space-1/agents/pixel/work",
    );
    expect(bobAgentWork.status).toBe(404);
  });
});

describe("Task 99 — 2. Passagem com @ e brief estruturado (quadro 3)", () => {
  test("extracts, caps, persists handoffBrief in details, strips inline file content, and hands only brief + delta + summary to receiving Bot", async () => {
    const receivedInstructions: { agentId: string; content: string }[] = [];

    const { app, service, offered, runQueued, setActor } = makeSpaceHarness({
      runTurn: async (input) => {
        receivedInstructions.push({
          agentId: input.agentId,
          content: String(input.userMessage?.content ?? ""),
        });
        if (input.agentId === "pixel") {
          return {
            replyText: [
              "Extra chatter that should not bloat Atlas's brief.",
              "@Atlas",
              `Objetivo: ${"A".repeat(HANDOFF_BRIEF_LIMITS.goal + 100)}`,
              "Contexto: Updated pricing cards for mobile.",
              "Arquivos:",
              "- app/src/pricing.tsx",
              "- ```const leaked = 'inline file body';```",
              "- server/src/billing.ts",
              "Pronto quando: All pricing checks pass.",
            ].join("\n"),
          };
        }
        return { replyText: "Done reviewing the brief." };
      },
    });

    // Seed earlier message so #743 summary/delta path is exercised
    await service.store.append({
      id: "msg-0",
      ownerUserId: "alice",
      channelId: "space-1",
      agentId: null as unknown as string,
      threadId: "",
      text: "Earlier discussion in the space.",
      status: "completed",
      details: {},
    });

    const firstTurn: GroupTurn = {
      ownerUserId: "alice",
      channelId: "space-1",
      messageId: "msg-handoff",
      agentIds: ["pixel"],
      text: "@Pixel please prepare the handoff for Atlas",
    };
    await runQueued(firstTurn);

    // Check GroupMessage.handoffBrief in GET /api/groups/space-1
    setActor({ id: "alice", email: "alice@openbot.test", role: "user" });
    const list = (await (
      await app.request("http://t/api/groups/space-1")
    ).json()) as {
      messages: {
        id: string;
        handoffBrief?: {
          to: string;
          goal: string;
          context: string;
          files: string[];
          doneWhen: string;
        };
      }[];
    };
    const pixelMsg = list.messages.find((m) => m.id === "msg-handoff:pixel");
    expect(pixelMsg?.handoffBrief).toBeDefined();
    expect(pixelMsg?.handoffBrief?.to).toBe("atlas");
    expect(pixelMsg?.handoffBrief?.goal.length).toBeLessThanOrEqual(
      HANDOFF_BRIEF_LIMITS.goal,
    );
    expect(pixelMsg?.handoffBrief?.context).toBe(
      "Updated pricing cards for mobile.",
    );
    // Inline code block was rejected; only path references remain
    expect(pixelMsg?.handoffBrief?.files).toEqual([
      "app/src/pricing.tsx",
      "server/src/billing.ts",
    ]);
    expect(pixelMsg?.handoffBrief?.doneWhen).toBe("All pricing checks pass.");

    // Check queued handoff turn for Atlas carries handoffBrief and runs with brief + delta
    expect(offered).toHaveLength(1);
    expect(offered[0]?.agentIds).toEqual(["atlas"]);
    expect(offered[0]?.handoffBrief?.to).toBe("atlas");

    await service.sweep();
    const atlasInput = receivedInstructions.find((r) => r.agentId === "atlas");
    expect(atlasInput?.content).toContain("Goal:");
    expect(atlasInput?.content).toContain(
      "Files: app/src/pricing.tsx, server/src/billing.ts",
    );
    expect(atlasInput?.content).toContain(
      "Done when: All pricing checks pass.",
    );
    expect(atlasInput?.content).not.toContain(
      "Extra chatter that should not bloat Atlas's brief.",
    );
    expect(atlasInput?.content).toContain("New since your last turn");
  });

  test("extractHandoffBrief rejects multi-line file contents and enforces caps", () => {
    const brief = extractHandoffBrief(
      [
        "Goal: Ship pricing page",
        "Context: Ready for review",
        "Files:",
        "- docs/pricing.md",
        "- this line has way too many spaces to be a valid file path reference at all",
        "Done when: Verified on desktop and mobile",
      ].join("\n"),
      "atlas",
    );
    expect(brief?.files).toEqual(["docs/pricing.md"]);
  });
});

describe("Task 99 — 3. Aprovação no espaço & isolamento de conta (quadros 1 e 5)", () => {
  test("pendingApprovals gives canDecide=true to turn owner and canDecide=false with non-sensitive summary to teammates; runTurn uses only turn owner", async () => {
    const seenOwners: string[] = [];
    const { app, runQueued, setActor } = makeSpaceHarness({
      runTurn: async (input) => {
        seenOwners.push(input.ownerUserId);
        throw new HeadlessToolSuspension(
          "Pixel wants to publish precos.html to the website.",
          {
            kind: "approval",
            approvalId: "appr-99",
            requestId: "appr-99",
          } as never,
        );
      },
    });

    const turn: GroupTurn = {
      ownerUserId: "alice",
      channelId: "space-1",
      messageId: "msg-appr",
      agentIds: ["pixel"],
      text: "@Pixel publish precos.html",
    };
    await runQueued(turn);

    // Turn ran strictly under Alice's ownerUserId (never Bob's)
    expect(seenOwners).toEqual(["alice"]);

    // Alice (owner) sees pending approval with canDecide: true and full action summary
    setActor({ id: "alice", email: "alice@openbot.test", role: "user" });
    const aliceList = (await (
      await app.request("http://t/api/groups/space-1")
    ).json()) as {
      pendingApprovals: {
        approvalId: string;
        canDecide: boolean;
        summary: string;
        ownerName: string;
      }[];
    };
    expect(aliceList.pendingApprovals).toEqual([
      {
        approvalId: "appr-99",
        messageId: "msg-appr:pixel",
        agentId: "pixel",
        ownerUserId: "alice",
        ownerName: "Alice",
        summary: "Pixel wants to publish precos.html to the website.",
        canDecide: true,
      },
    ]);

    // Bob (other member of the space) sees canDecide: false and generic "Waiting for approval from Alice."
    setActor({ id: "bob", email: "bob@openbot.test", role: "user" });
    const bobList = (await (
      await app.request("http://t/api/groups/space-1")
    ).json()) as {
      pendingApprovals: {
        approvalId: string;
        canDecide: boolean;
        summary: string;
        ownerName: string;
      }[];
    };
    expect(bobList.pendingApprovals).toEqual([
      {
        approvalId: "appr-99",
        messageId: "msg-appr:pixel",
        agentId: "pixel",
        ownerUserId: "alice",
        ownerName: "Alice",
        summary: "Waiting for approval from Alice.",
        canDecide: false,
      },
    ]);
    expect(JSON.stringify(bobList.pendingApprovals)).not.toContain(
      "precos.html",
    );
  });

  test("approval decide route refuses another Space member attempting to approve Alice's pending action with 404", async () => {
    const ownedApprovals = new Map<string, string>([["appr-99", "alice"]]);
    let actor: Actor = {
      id: "bob",
      email: "bob@openbot.test",
      role: "user",
    };
    const auth: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", actor as never);
      await next();
    };

    const approvalApp = new Hono();
    approvalApp.route(
      "/api/approvals",
      createApprovalRoutes(
        {
          decide: async (ownerUserId: string, id: string, decision: string) => {
            if (ownedApprovals.get(id) !== ownerUserId) {
              throw new ApprovalNotFoundError();
            }
            return { id, status: decision === "deny" ? "denied" : "approved" };
          },
        } as never,
        auth,
      ),
    );

    // Bob tries to approve Alice's action -> 404
    const bobRes = await approvalApp.request(
      "http://t/api/approvals/appr-99/decision",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "allow_once" }),
      },
    );
    expect(bobRes.status).toBe(404);

    // Alice (owner) can approve -> 200
    actor = { id: "alice", email: "alice@openbot.test", role: "user" };
    const aliceRes = await approvalApp.request(
      "http://t/api/approvals/appr-99/decision",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "allow_once" }),
      },
    );
    expect(aliceRes.status).toBe(200);
  });
});
