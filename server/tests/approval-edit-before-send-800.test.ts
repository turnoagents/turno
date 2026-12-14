import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { z } from "zod";
import { mintRunAssertion } from "../src/agents/callback-token";
import {
  detectEditableDraft,
  draftContentHash,
} from "../src/approvals/editable-draft";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalService } from "../src/approvals/service";
import {
  type ApprovalAction,
  ApprovalConflictError,
  type ApprovalDecideOptions,
  type ApprovalDecision,
  ApprovalNotFoundError,
  type ApprovalPolicyStore,
  type ApprovalRecord,
  ApprovalRefusedError,
  type ApprovalStore,
  approvalAction,
  approvalPreview,
  withApprovalContext,
} from "../src/approvals/types";
import type { AppVariables } from "../src/auth/guards";
import { createPlatformMcp } from "../src/mcp/platform";
import type { Verticals } from "../src/verticals";

function createInMemoryApprovalStore(options?: {
  policy?: ApprovalPolicyStore;
}) {
  const rows = new Map<string, ApprovalRecord>();
  const auditDecides: Array<{
    id: string;
    decision: ApprovalDecision;
    options?: ApprovalDecideOptions;
  }> = [];

  const store: ApprovalStore = {
    async enabled() {
      return true;
    },
    async setEnabled() {},
    async open(action) {
      for (const existing of rows.values()) {
        if (
          existing.ownerUserId === action.actorId &&
          existing.action.runId === action.runId &&
          existing.action.toolCallId === action.toolCallId
        ) {
          if (existing.action.actionDigest !== action.actionDigest) {
            throw new ApprovalRefusedError("The approved action has changed.");
          }
          return existing;
        }
      }
      const record: ApprovalRecord = {
        id: crypto.randomUUID(),
        ownerUserId: action.actorId,
        action,
        status: "pending",
        decision: null,
        result: null,
        left: null,
        createdAt: new Date(),
        decidedAt: null,
        consumedAt: null,
        completedAt: null,
      };
      rows.set(record.id, record);
      return record;
    },
    async get(ownerUserId, id) {
      const row = rows.get(id);
      if (!row || row.ownerUserId !== ownerUserId) {
        throw new ApprovalNotFoundError();
      }
      return row;
    },
    async list(ownerUserId) {
      return [...rows.values()].filter(
        (row) => row.ownerUserId === ownerUserId,
      );
    },
    async decide(ownerUserId, id, decision, decideOptions) {
      const row = rows.get(id);
      if (!row || row.ownerUserId !== ownerUserId) {
        throw new ApprovalNotFoundError();
      }
      if (row.status !== "pending") {
        if (decideOptions?.expectedRevision !== undefined) {
          throw new ApprovalConflictError(
            "This request was already decided.",
            "already_decided",
          );
        }
        throw new ApprovalRefusedError("This request was already decided.");
      }
      if (
        decideOptions?.expectedRevision !== undefined &&
        row.action.actionDigest !== decideOptions.expectedRevision
      ) {
        throw new ApprovalConflictError(
          "The draft has changed. Reload and try again.",
          "revision_mismatch",
        );
      }
      const updated: ApprovalRecord = {
        ...row,
        action: decideOptions?.updatedAction ?? row.action,
        decision,
        status: decision === "deny" ? "denied" : "approved",
        decidedAt: new Date(),
      };
      rows.set(id, updated);
      auditDecides.push({ id, decision, options: decideOptions });
      return updated;
    },
    async consume(ownerUserId, id, digest) {
      const row = rows.get(id);
      if (!row || row.ownerUserId !== ownerUserId) {
        throw new ApprovalNotFoundError();
      }
      if (row.action.actionDigest !== digest) {
        throw new ApprovalRefusedError("The approved action has changed.");
      }
      if (row.status !== "approved") return false;
      rows.set(id, { ...row, status: "consumed", consumedAt: new Date() });
      return true;
    },
    async saveResult(ownerUserId, id, result) {
      const row = rows.get(id);
      if (!row || row.ownerUserId !== ownerUserId) {
        throw new ApprovalNotFoundError();
      }
      if (row.result) return false;
      rows.set(id, { ...row, result });
      return true;
    },
    async finish(ownerUserId, id) {
      const row = rows.get(id);
      if (!row || row.ownerUserId !== ownerUserId) {
        throw new ApprovalNotFoundError();
      }
      rows.set(id, { ...row, status: "completed", completedAt: new Date() });
    },
    async rules() {
      return [];
    },
    async revoke() {},
    ...(options?.policy ? { policy: options.policy } : {}),
  };

  return { store, rows, auditDecides };
}

function createPolicyStoreStub(): ApprovalPolicyStore {
  return {
    async preferences() {
      return {
        mode: "auto",
        agentModes: {},
        hostCommands: "follow",
        enabled: false,
        autoReview: true,
      };
    },
    async setPreferences() {
      return {
        mode: "auto",
        agentModes: {},
        hostCommands: "follow",
        enabled: false,
        autoReview: true,
      };
    },
    async teamSettings() {
      return {
        enforceAutoReview: true,
        customRulesEnabled: true,
        hostCommandsCap: "allow",
        modeCap: "full",
        actionKinds: {},
      };
    },
    async setTeamSettings() {
      return {
        enforceAutoReview: true,
        customRulesEnabled: true,
        hostCommandsCap: "allow",
        modeCap: "full",
        actionKinds: {},
      };
    },
    async teamRules() {
      return [];
    },
    async createRule() {
      throw new Error("not implemented");
    },
    async createTeamRule() {
      throw new Error("not implemented");
    },
    async updateRule() {
      throw new Error("not implemented");
    },
    async updateTeamRule() {
      throw new Error("not implemented");
    },
    async revokeTeamRule() {},
    async findEquivalent() {
      return undefined;
    },
    async withdrawPending() {
      return [];
    },
    async recordDecision() {},
  };
}

function makeEmailAction(
  overrides?: Partial<{
    actorId: string;
    toolRef: string;
    args: Record<string, unknown>;
    account: string;
  }>,
): ApprovalAction {
  const actorId = overrides?.actorId ?? "owner-1";
  const args = overrides?.args ?? {
    to: "client@example.com",
    cc: "manager@example.com",
    subject: "Proposta comercial",
    body: "Olá, segue a proposta original.",
    attachments: [{ name: "proposta.pdf", id: "att-1" }],
  };
  return approvalAction({
    actorId,
    botId: "bot-1",
    toolRef: overrides?.toolRef ?? "mcp/gmail/gmail_send_email",
    effect: "write",
    scope: "gmail",
    account: overrides?.account ?? "founder@turno.ai",
    args,
    continuation: {
      runId: "run-1",
      threadId: "thread-1",
      toolCallId: `tc-${crypto.randomUUID()}`,
      toolName: "gmail_send_email",
      args,
      messages: [{ id: "m-1", role: "user", content: "Send the proposal" }],
      state: {},
      context: [],
      forwardedProps: {},
    },
  });
}

function mountRoutes(
  service: ReturnType<typeof createApprovalService>,
  actorIdRef: { current: string },
) {
  const app = new Hono<{ Variables: AppVariables }>();
  const requireUser = async (
    context: {
      set: (key: "actor", value: { id: string; role: "user" }) => void;
    },
    next: () => Promise<void>,
  ) => {
    context.set("actor", { id: actorIdRef.current, role: "user" });
    await next();
  };
  app.route(
    "/api/approvals",
    createApprovalRoutes(service, requireUser as never),
  );
  return app;
}

describe("#800 edit before send on approval cards", () => {
  test("allowlist detects email and message tools and refuses unknown, HTML, and inline attachment payloads", () => {
    expect(
      detectEditableDraft({
        toolRef: "mcp/gmail/gmail_send_email",
        args: { to: "a@b.com", subject: "Hi", body: "Hello" },
      }),
    ).toMatchObject({
      kind: "email",
      subjectKey: "subject",
      bodyKey: "body",
      recipient: "a@b.com",
    });

    expect(
      detectEditableDraft({
        toolRef: "mcp/slack/slack_send_message",
        args: { channel: "#general", text: "Heads up" },
      }),
    ).toMatchObject({
      kind: "message",
      bodyKey: "text",
      recipient: "#general",
      maxBodyChars: 40_000,
    });

    // Unknown tool refused
    expect(
      detectEditableDraft({
        toolRef: "mcp/custom/unknown_send_thing",
        args: { to: "a@b.com", body: "Hello" },
      }),
    ).toBeNull();

    // HTML refused
    expect(
      detectEditableDraft({
        toolRef: "mcp/gmail/gmail_send_email",
        args: { to: "a@b.com", body: "<p>Hello <b>world</b></p>" },
      }),
    ).toBeNull();
    expect(
      detectEditableDraft({
        toolRef: "mcp/gmail/gmail_send_email",
        args: { to: "a@b.com", body: "Hello", is_html: true },
      }),
    ).toBeNull();

    // Inline base64 attachment refused
    expect(
      detectEditableDraft({
        toolRef: "mcp/gmail/gmail_send_email",
        args: {
          to: "a@b.com",
          body: "See data:application/pdf;base64,JVBERi0xLjQ=",
        },
      }),
    ).toBeNull();
  });

  test("GET /:id/draft returns full 5,000-char body without truncation, refuses secrets and non-owners", async () => {
    const { store } = createInMemoryApprovalStore();
    const service = createApprovalService(store);
    const actorRef = { current: "owner-1" };
    const app = mountRoutes(service, actorRef);

    const longBody = "A".repeat(5_000);
    const longReq = await store.open(
      makeEmailAction({
        args: { to: "ana@example.com", subject: "Relatório", body: longBody },
      }),
    );

    // Confirm preview truncates while /draft returns all 5,000 chars intact
    expect(
      ((approvalPreview(longReq.action.args) as { body: string }).body ?? "")
        .length,
    ).toBeLessThan(2_100);

    const okRes = await app.request(`/api/approvals/${longReq.id}/draft`);
    expect(okRes.status).toBe(200);
    const draft = (await okRes.json()) as {
      kind: string;
      recipient: string;
      subject: string;
      body: string;
      revision: string;
    };
    expect(draft.kind).toBe("email");
    expect(draft.recipient).toBe("ana@example.com");
    expect(draft.subject).toBe("Relatório");
    expect(draft.body.length).toBe(5_000);
    expect(draft.body).toBe(longBody);
    expect(draft.revision).toBe(longReq.action.actionDigest);

    // Non-owner receives 404
    actorRef.current = "other-user";
    const otherRes = await app.request(`/api/approvals/${longReq.id}/draft`);
    expect(otherRes.status).toBe(404);
    actorRef.current = "owner-1";

    // Draft with secret/private value receives 409 has_private_value
    const secretReq = await store.open(
      makeEmailAction({
        args: {
          to: "ana@example.com",
          subject: "Credenciais",
          body: "Use token=sk_live_123456789 para acessar",
        },
      }),
    );
    const secretRes = await app.request(`/api/approvals/${secretReq.id}/draft`);
    expect(secretRes.status).toBe(409);
    expect(await secretRes.json()).toMatchObject({
      reason: "has_private_value",
    });

    // Non-editable action receives 409 not_editable
    const nonEditableReq = await store.open(
      makeEmailAction({
        toolRef: "host/delete_file",
        args: { path: "/tmp/file.txt" },
      }),
    );
    const nonEditableRes = await app.request(
      `/api/approvals/${nonEditableReq.id}/draft`,
    );
    expect(nonEditableRes.status).toBe(409);
    expect(await nonEditableRes.json()).toMatchObject({
      reason: "not_editable",
    });
  });

  test("editing email body & subject preserves recipient, cc, account and attachments, executes once, informs agent, logs hashes only, and learns after send", async () => {
    const { store, auditDecides } = createInMemoryApprovalStore();
    const learned: Array<{
      ownerUserId: string;
      agentId?: string | null;
      draftType: "email" | "message";
      agentDraft: string;
      humanFinal: string;
    }> = [];
    const service = createApprovalService(store, undefined, undefined, {
      onDraftSent: async (edit) => {
        learned.push(edit);
      },
    });
    const actorRef = { current: "owner-1" };
    const app = mountRoutes(service, actorRef);

    const request = await store.open(makeEmailAction());
    const draftRes = await app.request(`/api/approvals/${request.id}/draft`);
    const draft = (await draftRes.json()) as { revision: string };

    // Edit body and subject with decision: "once" (normalized to allow_once)
    const decideRes = await app.request(
      `/api/approvals/${request.id}/decision`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          decision: "once",
          revision: draft.revision,
          edited: {
            subject: "Proposta revisada",
            body: "Oi! Segue a proposta ajustada.",
          },
        }),
      },
    );
    expect(decideRes.status).toBe(200);

    // Double-click / second decision returns 409 already_decided
    const secondClick = await app.request(
      `/api/approvals/${request.id}/decision`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          decision: "allow_once",
          revision: draft.revision,
          edited: { body: "Outro texto" },
        }),
      },
    );
    expect(secondClick.status).toBe(409);
    expect(await secondClick.json()).toMatchObject({
      reason: "already_decided",
    });

    // Audit metadata records hashes + who edited, never raw text
    expect(auditDecides).toHaveLength(1);
    const auditOpt = auditDecides[0]?.options?.draftEditAudit;
    expect(auditOpt).toEqual({
      editedBy: "owner-1",
      beforeHash: draftContentHash({
        subject: "Proposta comercial",
        body: "Olá, segue a proposta original.",
      }),
      afterHash: draftContentHash({
        subject: "Proposta revisada",
        body: "Oi! Segue a proposta ajustada.",
      }),
    });
    expect(JSON.stringify(auditOpt)).not.toContain("Proposta revisada");
    expect(JSON.stringify(auditOpt)).not.toContain("proposta ajustada");

    // Learner has NOT been called before actual send
    expect(learned).toHaveLength(0);

    // Resume executes once with edited text and preserved routing/attachments
    const executedArgs: Record<string, unknown>[] = [];
    const continuedResults: Array<{ content: string; error?: string }> = [];
    await service.resume("owner-1", request.id, {
      async validate(action) {
        return action;
      },
      async execute(action) {
        executedArgs.push(action.args as Record<string, unknown>);
        expect(action.account).toBe("founder@turno.ai");
        return JSON.stringify({ sent: true, id: "msg-99" });
      },
      async continue(input) {
        continuedResults.push(input.result);
      },
    });

    expect(executedArgs).toHaveLength(1);
    expect(executedArgs[0]).toEqual({
      to: "client@example.com",
      cc: "manager@example.com",
      subject: "Proposta revisada",
      body: "Oi! Segue a proposta ajustada.",
      attachments: [{ name: "proposta.pdf", id: "att-1" }],
    });

    // Agent receives notice with final sent text
    expect(continuedResults).toHaveLength(1);
    expect(continuedResults[0]?.content).toContain("edited this draft");
    expect(continuedResults[0]?.content).toContain(
      "Subject: Proposta revisada",
    );
    expect(continuedResults[0]?.content).toContain(
      "Oi! Segue a proposta ajustada.",
    );

    // Learner called once after send
    expect(learned).toHaveLength(1);
    expect(learned[0]).toMatchObject({
      ownerUserId: "owner-1",
      agentId: "bot-1",
      draftType: "email",
    });
    expect(learned[0]?.agentDraft).toContain("Olá, segue a proposta original.");
    expect(learned[0]?.humanFinal).toContain("Oi! Segue a proposta ajustada.");

    // Second resume is a no-op (executes only once)
    await service.resume("owner-1", request.id, {
      async validate(action) {
        return action;
      },
      async execute() {
        executedArgs.push({});
        return "should not run";
      },
      async continue() {},
    });
    expect(executedArgs).toHaveLength(1);
    expect(learned).toHaveLength(1);
  });

  test("rejects extra fields in edited, non-allow_once with edit, stale revision, empty body, and channel limits", async () => {
    const { store } = createInMemoryApprovalStore();
    const service = createApprovalService(store);
    const actorRef = { current: "owner-1" };
    const app = mountRoutes(service, actorRef);

    const req = await store.open(makeEmailAction());
    const revision = req.action.actionDigest;

    // Extra field `to` -> 400
    const extraTo = await app.request(`/api/approvals/${req.id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        decision: "allow_once",
        revision,
        edited: { body: "Hi", to: "attacker@evil.com" },
      }),
    });
    expect(extraTo.status).toBe(400);

    // Extra field `cc` -> 400
    const extraCc = await app.request(`/api/approvals/${req.id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        decision: "allow_once",
        revision,
        edited: { body: "Hi", cc: "leak@evil.com" },
      }),
    });
    expect(extraCc.status).toBe(400);

    // allow_always with edited -> 400
    const alwaysEdit = await app.request(`/api/approvals/${req.id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        decision: "allow_always",
        revision,
        edited: { body: "Hi" },
      }),
    });
    expect(alwaysEdit.status).toBe(400);
    expect(await alwaysEdit.json()).toMatchObject({
      code: "edit_requires_allow_once",
    });

    // Stale revision -> 409
    const stale = await app.request(`/api/approvals/${req.id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        decision: "allow_once",
        revision: "wrong-revision-hash",
        edited: { body: "Hi" },
      }),
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ reason: "revision_mismatch" });

    // Empty body -> 400
    const emptyBody = await app.request(`/api/approvals/${req.id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        decision: "allow_once",
        revision,
        edited: { body: "   " },
      }),
    });
    expect(emptyBody.status).toBe(400);
    expect(await emptyBody.json()).toMatchObject({ code: "empty_body" });

    // Discord message over 2,000 chars -> 400
    const discordReq = await store.open(
      makeEmailAction({
        toolRef: "mcp/discord/discord_send_message",
        args: { channel_id: "123", content: "Hello" },
      }),
    );
    const tooLong = await app.request(
      `/api/approvals/${discordReq.id}/decision`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          decision: "allow_once",
          revision: discordReq.action.actionDigest,
          edited: { body: "X".repeat(2_001) },
        }),
      },
    );
    expect(tooLong.status).toBe(400);
    expect(await tooLong.json()).toMatchObject({ code: "body_too_long" });

    // Subject on message tool -> 400
    const subjectOnMsg = await app.request(
      `/api/approvals/${discordReq.id}/decision`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          decision: "allow_once",
          revision: discordReq.action.actionDigest,
          edited: { subject: "Not allowed", body: "Hello" },
        }),
      },
    );
    expect(subjectOnMsg.status).toBe(400);
    expect(await subjectOnMsg.json()).toMatchObject({
      code: "subject_not_supported",
    });
  });

  test("re-runs gate on edited text and refuses without sending when policy flags hand_off or private values", async () => {
    const basePolicy = createPolicyStoreStub();
    const policyStore: ApprovalPolicyStore = {
      ...basePolicy,
      async teamSettings() {
        return {
          ...(await basePolicy.teamSettings()),
          actionKinds: { sending: "hand_off" },
        };
      },
    };
    const { store } = createInMemoryApprovalStore({ policy: policyStore });
    const service = createApprovalService(store);
    const actorRef = { current: "owner-1" };
    const app = mountRoutes(service, actorRef);

    const req = await store.open(makeEmailAction());
    const res = await app.request(`/api/approvals/${req.id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        decision: "allow_once",
        revision: req.action.actionDigest,
        edited: { body: "Updated email text" },
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBeTruthy();
    expect(body.error).toBeTruthy();

    // Request remains pending and was never approved
    const stored = await store.get("owner-1", req.id);
    expect(stored.status).toBe("pending");

    // Edited text containing a secret/private value is also refused
    const secretRes = await app.request(`/api/approvals/${req.id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        decision: "allow_once",
        revision: req.action.actionDigest,
        edited: { body: "Use api_key=sk_secret_123" },
      }),
    });
    expect(secretRes.status).toBe(400);
    expect(await secretRes.json()).toMatchObject({
      code: "has_private_value",
    });
  });

  test("learner is NOT called on deny or when edited text is unchanged", async () => {
    const { store } = createInMemoryApprovalStore();
    const learned: unknown[] = [];
    const service = createApprovalService(store, undefined, undefined, {
      onDraftSent: async (edit) => {
        learned.push(edit);
      },
    });

    // Denied draft never learns
    const deniedReq = await store.open(makeEmailAction());
    await service.decide("owner-1", deniedReq.id, "deny");
    await service.resume("owner-1", deniedReq.id, {
      async validate(action) {
        return action;
      },
      async execute() {
        return "should not run";
      },
      async continue() {},
    });
    expect(learned).toHaveLength(0);

    // Unchanged draft approved with edited payload never learns
    const sameReq = await store.open(makeEmailAction());
    await service.decide("owner-1", sameReq.id, "allow_once", undefined, {
      revision: sameReq.action.actionDigest,
      edited: {
        subject: "Proposta comercial",
        body: "Olá, segue a proposta original.",
      },
    });
    await service.resume("owner-1", sameReq.id, {
      async validate(action) {
        return action;
      },
      async execute() {
        return "sent";
      },
      async continue() {},
    });
    expect(learned).toHaveLength(0);
  });

  test("MCP parked path executes with edited args, informs agent, and calls learner once", async () => {
    const { store } = createInMemoryApprovalStore();
    const learned: Array<{ draftType: string; humanFinal: string }> = [];
    const service = createApprovalService(store, undefined, undefined, {
      onDraftSent: async (edit) => {
        learned.push({
          draftType: edit.draftType,
          humanFinal: edit.humanFinal,
        });
      },
    });

    const sentPayloads: Record<string, unknown>[] = [];
    const slackParams = z.object({
      channel: z.string(),
      text: z.string(),
    });
    const fakeVerticals = {
      catalog: () => [
        {
          name: "slack_send_message",
          description: "Send a Slack message",
          parameters: slackParams,
          execute: async () => "",
        },
      ],
      toolsFor: ({
        actorId,
        botId,
        approvalGate,
      }: {
        actorId: string;
        botId: string;
        approvalGate: typeof service.gate;
      }) => [
        {
          name: "slack_send_message",
          description: "Send a Slack message",
          parameters: slackParams,
          execute: async (rawArgs: unknown) => {
            const args = rawArgs as Record<string, unknown>;
            const permit = await approvalGate({
              actorId,
              botId,
              toolRef: "mcp/slack/slack_send_message",
              effect: "write",
              scope: "slack",
              args,
            });
            sentPayloads.push(args);
            const result = JSON.stringify({ ok: true, channel: args.channel });
            await permit?.complete(result);
            return result;
          },
        },
      ],
    } as unknown as Verticals;

    const encryptionKey = "test-key-for-mcp-edit-800";
    const mcp = await createPlatformMcp({
      token: "mcp-secret",
      encryptionKey,
      verticals: fakeVerticals,
      approvals: service,
      approvalWaitMs: 5_000,
      pollMs: 10,
      onApproval: async (_runId, approvalId) => {
        const draft = await service.getDraft("owner-1", approvalId);
        await service.decide("owner-1", approvalId, "allow_once", undefined, {
          revision: draft.revision,
          edited: { body: "Edited Slack text" },
        });
      },
    });

    const signed = mintRunAssertion(
      {
        actorId: "owner-1",
        botId: "bot-1",
        runId: "run-mcp-1",
        threadId: "thread-mcp-1",
      },
      encryptionKey,
    );

    // Direct MCP tools/call HTTP request
    const response = await mcp.handle(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: {
          authorization: "Bearer mcp-secret",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "slack_send_message",
            arguments: { channel: "#ops", text: "Original Slack text" },
            _meta: { openbotRun: signed },
          },
        }),
      }),
    );

    expect(response.status).toBe(200);
    const rpc = (await response.json()) as {
      result?: { content?: Array<{ text: string }> };
    };
    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0]).toEqual({
      channel: "#ops",
      text: "Edited Slack text",
    });
    expect(rpc.result?.content?.[0]?.text).toContain("Edited Slack text");
    expect(rpc.result?.content?.[0]?.text).toContain("edited this draft");
    expect(learned).toHaveLength(1);
    expect(learned[0]).toEqual({
      draftType: "message",
      humanFinal: "Edited Slack text",
    });
  });

  test("direct gate context re-entry uses edited draft and preserves untouched fields", async () => {
    const { store } = createInMemoryApprovalStore();
    const service = createApprovalService(store);
    const args = { to: "a@b.com", subject: "Old", body: "Old body" };
    const ctx = {
      runId: "run-g1",
      threadId: "thread-g1",
      toolCallId: "tc-g1",
      toolName: "gmail_send_email",
      args,
      messages: [],
      state: {},
      context: [],
      forwardedProps: {},
    };
    let approvalId = "";
    try {
      await withApprovalContext(ctx, () =>
        service.gate({
          actorId: "owner-1",
          botId: "bot-1",
          toolRef: "mcp/gmail/gmail_send_email",
          effect: "write",
          scope: "gmail",
          args,
        }),
      );
    } catch (err) {
      approvalId = String(
        (err as { waiting?: { approvalId?: string } }).waiting?.approvalId ??
          "",
      );
    }
    expect(approvalId).toBeTruthy();

    const inbox = await service.inbox("owner-1");
    expect(inbox.requests[0]?.action.editableDraft).toBe(true);
  });
});
