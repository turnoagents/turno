import { describe, expect, test } from "bun:test";
import {
  mintRunAssertion,
  type RunAssertion,
  readRunAssertion,
} from "../src/agents/callback-token";
import {
  authorizeConnectorTool,
  DelegationScopeError,
  delegateRunAssertion,
  type ExecutionConnector,
} from "../src/agents/execution-identity";
import type { AuditEventInput, AuditStore } from "../src/audit";

const KEY = "execution-identity-test-key";

function run(
  actorId: string,
  botId: string,
  scopes?: string[],
  runId = `run-${actorId}`,
): RunAssertion {
  const signed = mintRunAssertion(
    {
      actorId,
      botId,
      runId,
      threadId: `thread-${actorId}`,
      ...(scopes ? { scopes } : {}),
    },
    KEY,
  );
  const assertion = readRunAssertion(signed, KEY);
  if (!assertion) throw new Error("the test token did not round-trip");
  return assertion;
}

function auditStore() {
  const rows: AuditEventInput[] = [];
  const store: AuditStore = {
    async insert(event) {
      rows.push(event);
    },
  };
  return { store, rows };
}

const gmailOfA: ExecutionConnector = {
  id: "gmail-a",
  ownerUserId: "user-a",
  app: "gmail",
};

describe("a run may use only the connector of the person it names", () => {
  test("B is refused with 403, an audit row, and no execution or approval", async () => {
    const audit = auditStore();
    let executed = 0;
    let approvals = 0;
    const verdict = await authorizeConnectorTool({
      assertion: run("user-b", "bot-b", ["mcp:gmail"]),
      connector: gmailOfA,
      toolRef: "gmail/send",
      requiredScope: "mcp:gmail",
      audit: audit.store,
      execute: async () => {
        executed += 1;
        approvals += 1;
        return "sent";
      },
    });

    expect(verdict).toEqual({
      ok: false,
      status: 403,
      reason: "This connector belongs to another person.",
    });
    expect(executed).toBe(0);
    expect(approvals).toBe(0);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({
      eventType: "mcp.call_rejected",
      actorUserId: "user-b",
      targetId: "gmail/send",
      payload: {
        actor: "user-b",
        bot: "bot-b",
        thread: "thread-user-b",
        run: "run-user-b",
        connector: "gmail-a",
        refusal: "connector_not_owned",
        reason: "This connector belongs to another person.",
      },
    });
  });

  test("A is accepted and the executor runs once", async () => {
    const audit = auditStore();
    let executed = 0;
    const verdict = await authorizeConnectorTool({
      assertion: run("user-a", "bot-a", ["mcp:gmail"]),
      connector: gmailOfA,
      toolRef: "gmail/send",
      requiredScope: "mcp:gmail",
      audit: audit.store,
      execute: async () => {
        executed += 1;
        return "sent";
      },
    });

    expect(verdict).toEqual({ ok: true, value: "sent" });
    expect(executed).toBe(1);
    expect(audit.rows).toEqual([]);
  });

  test("a scope the run does not carry is refused before execution", async () => {
    let executed = 0;
    const verdict = await authorizeConnectorTool({
      assertion: run("user-a", "bot-a", ["mcp:calendar"]),
      connector: gmailOfA,
      toolRef: "gmail/send",
      requiredScope: "mcp:gmail",
      execute: async () => {
        executed += 1;
        return "sent";
      },
    });

    expect(verdict).toMatchObject({ ok: false, status: 403 });
    expect(verdict.ok).toBeFalse();
    expect(executed).toBe(0);
  });
});

describe("delegation only narrows authority", () => {
  test("a child keeps the person and can carry a subset of the parent's scopes", () => {
    const parent = run("user-a", "bot-a", ["mcp:gmail", "mcp:calendar"]);
    const signed = delegateRunAssertion(
      parent,
      { botId: "bot-b", runId: "run-child", scopes: ["mcp:gmail"] },
      KEY,
    );
    const child = readRunAssertion(signed, KEY);
    expect(child).toMatchObject({
      actorId: "user-a",
      botId: "bot-b",
      runId: "run-child",
      threadId: "thread-user-a",
      parentRunId: "run-user-a",
      delegatedBy: "bot-a",
      depth: 1,
      scopes: ["mcp:gmail"],
    });
  });

  test("an omitted scope inherits the parent's scopes, never adds one", () => {
    const parent = run("user-a", "bot-a", ["mcp:gmail"]);
    const child = readRunAssertion(
      delegateRunAssertion(parent, { botId: "bot-b", runId: "run-child" }, KEY),
      KEY,
    );
    expect(child?.scopes).toEqual(["mcp:gmail"]);
  });

  test("asking for a scope the parent does not have is refused", () => {
    const parent = run("user-a", "bot-a", ["mcp:gmail"]);
    expect(() =>
      delegateRunAssertion(
        parent,
        {
          botId: "bot-b",
          runId: "run-child",
          scopes: ["mcp:gmail", "mcp:admin"],
        },
        KEY,
      ),
    ).toThrow(DelegationScopeError);
  });

  test("a child cannot add scope to a parent that carries none", () => {
    const parent = run("user-a", "bot-a");
    expect(() =>
      delegateRunAssertion(
        parent,
        {
          botId: "bot-b",
          runId: "run-child",
          scopes: ["mcp:gmail"],
        },
        KEY,
      ),
    ).toThrow(DelegationScopeError);
  });
});
