import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AUDIT_EVENT_WORDS } from "../../shared/audit-words";
import {
  createProblemReportHandler,
  isUnattendedProblemReportRun,
  maskProblemText,
  type ProblemReportAuditRecord,
  REPORT_PROBLEM_DESCRIPTION,
  REPORT_PROBLEM_EVENT,
  REPORT_PROBLEM_RESPONSE,
} from "../src/agents/report-problem-core";
import { reportProblemTools } from "../src/agents/report-problem-tool";
import type { AuditEventInput } from "../src/audit";

describe("report_problem tool for unattended runs (#799)", () => {
  test("absent in attended user chats, present in routine, subagent, check-in, and automation runs", () => {
    // Attended chat: never offered
    expect(isUnattendedProblemReportRun({})).toBe(false);
    expect(isUnattendedProblemReportRun({ initiator: undefined })).toBe(false);
    expect(
      isUnattendedProblemReportRun({ initiator: { kind: "person" } }),
    ).toBe(false);
    expect(
      isUnattendedProblemReportRun({
        initiator: { kind: "person" },
        subagent: false,
      }),
    ).toBe(false);

    // Routine: offered
    expect(
      isUnattendedProblemReportRun({
        initiator: { kind: "routine", id: "routine-daily-digest" },
      }),
    ).toBe(true);

    // Automation: offered (uses routine initiator with automation: prefix)
    expect(
      isUnattendedProblemReportRun({
        initiator: { kind: "routine", id: "automation:auto-42" },
      }),
    ).toBe(true);

    // Check-in: offered
    expect(
      isUnattendedProblemReportRun({
        initiator: { kind: "routine", id: "proactive:checkin-1" },
      }),
    ).toBe(true);

    // Responsibility / goal: offered
    expect(
      isUnattendedProblemReportRun({
        initiator: { kind: "responsibility", id: "goal-7" },
      }),
    ).toBe(true);

    // Subagent (even when parent was an attended person chat): offered
    expect(
      isUnattendedProblemReportRun({
        initiator: { kind: "person" },
        subagent: true,
      }),
    ).toBe(true);

    // Handoff originating from a routine: offered
    expect(
      isUnattendedProblemReportRun({
        initiator: {
          kind: "handoff",
          id: "handoff-1",
          origin: { kind: "routine", id: "routine-1" },
        },
      }),
    ).toBe(true);
  });

  test("description instructs naming what broke and never including secrets or file contents", () => {
    expect(REPORT_PROBLEM_DESCRIPTION.toLowerCase()).toContain("never");
    expect(REPORT_PROBLEM_DESCRIPTION.toLowerCase()).toContain("secret");
    expect(REPORT_PROBLEM_DESCRIPTION.toLowerCase()).toContain("file content");
  });

  test("returns the exact fixed pt-BR response and records an audit row with agent, run, and text", async () => {
    const recorded: ProblemReportAuditRecord[] = [];
    const handler = createProblemReportHandler({
      recorder: {
        record: async (event) => {
          recorded.push(event);
        },
      },
      ownerUserId: "user-1",
      agentId: "bot-finance",
      initiator: { kind: "routine", id: "routine-1" },
      defaultRunId: "run-abc",
    });

    const outcome = await handler.report({
      problem: "Jira search tool timed out with HTTP 504",
    });

    expect(outcome.response).toBe(
      "Registrado. Ninguém responde durante esta execução; siga com o que der.",
    );
    expect(outcome.response).toBe(REPORT_PROBLEM_RESPONSE);
    expect(outcome.count).toBe(1);
    expect(outcome.grouped).toBe(false);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      eventType: REPORT_PROBLEM_EVENT,
      targetType: "agent",
      targetId: "bot-finance",
      actorUserId: "user-1",
      payload: {
        bot: "bot-finance",
        agentId: "bot-finance",
        runId: "run-abc",
        text: "Jira search tool timed out with HTTP 504",
        count: 1,
      },
    });
  });

  test("groups identical reports in the same run with an incrementing counter and separates distinct reports or runs", async () => {
    const recorded: ProblemReportAuditRecord[] = [];
    const updatedCounts: Array<{ runId: string; count: number }> = [];

    const handler = createProblemReportHandler({
      recorder: {
        record: async (event) => {
          recorded.push(event);
        },
        updateGroupedCount: async (match, count) => {
          updatedCounts.push({ runId: match.runId, count });
        },
      },
      ownerUserId: "user-1",
      agentId: "bot-ops",
      initiator: { kind: "routine", id: "automation:auto-1" },
      defaultRunId: "run-1",
    });

    // Three identical reports (ignoring extra whitespace / case) in the same run -> 1 audit row, count reaches 3
    const r1 = await handler.report({
      problem: "Slack webhook returned 403 Forbidden",
    });
    const r2 = await handler.report({
      problem: "  slack webhook   returned 403 forbidden ",
    });
    const r3 = await handler.report({
      problem: "Slack webhook returned 403 Forbidden",
    });

    expect(r1.count).toBe(1);
    expect(r1.grouped).toBe(false);
    expect(r2.count).toBe(2);
    expect(r2.grouped).toBe(true);
    expect(r3.count).toBe(3);
    expect(r3.grouped).toBe(true);
    expect(r2.response).toBe(REPORT_PROBLEM_RESPONSE);
    expect(r3.response).toBe(REPORT_PROBLEM_RESPONSE);
    expect(recorded).toHaveLength(1);
    expect(updatedCounts).toEqual([
      { runId: "run-1", count: 2 },
      { runId: "run-1", count: 3 },
    ]);

    // A different problem in the same run -> new audit row
    const r4 = await handler.report({
      problem: "Google Drive quota exceeded",
    });
    expect(r4.count).toBe(1);
    expect(r4.grouped).toBe(false);
    expect(recorded).toHaveLength(2);

    // Same problem in a different run -> new audit row
    const r5 = await handler.report({
      problem: "Slack webhook returned 403 Forbidden",
      runId: "run-2",
    });
    expect(r5.count).toBe(1);
    expect(r5.grouped).toBe(false);
    expect(recorded).toHaveLength(3);
  });

  test("masks secret-like strings before saving to audit", async () => {
    const recorded: ProblemReportAuditRecord[] = [];
    const handler = createProblemReportHandler({
      recorder: {
        record: async (event) => {
          recorded.push(event);
        },
      },
      ownerUserId: "user-1",
      agentId: "bot-sec",
      initiator: { kind: "routine", id: "routine-sec" },
      defaultRunId: "run-sec",
    });

    const fakeApiKey = ["sk", "ant", "api03", "a".repeat(32)].join("-");
    const fakeGhToken = ["ghp", "b".repeat(36)].join("_");
    const fakePass = ["pass", "word=exampleVal99"].join("");
    const fakeUrlCred = [
      "https://",
      "admin",
      ":",
      "val88",
      "@api.example.com/v1",
    ].join("");
    const raw = `Auth failed with key ${fakeApiKey} and token ${fakeGhToken} and ${fakePass} and ${fakeUrlCred}`;
    const outcome = await handler.report({ problem: raw });

    expect(outcome.maskedText).not.toContain(fakeApiKey);
    expect(outcome.maskedText).not.toContain(fakeGhToken);
    expect(outcome.maskedText).not.toContain("exampleVal99");
    expect(outcome.maskedText).not.toContain("val88");
    expect(outcome.maskedText).toContain("[REDACTED]");
    expect(recorded[0]?.payload.text).toBe(outcome.maskedText);

    // A pt-BR agent writes "senha", "chave" or "credencial" instead of the English names.
    for (const raw of [
      "Login failed: senha: hunter2",
      "Login failed: senha = hunter2",
      "chave: abc123",
      "palavra-passe: abc123",
      "credencial: abc123",
    ]) {
      const masked = maskProblemText(raw);
      expect(masked).not.toContain("hunter2");
      expect(masked).not.toContain("abc123");
      expect(masked).toContain("[REDACTED]");
    }
    // An ordinary sentence keeps its words.
    expect(maskProblemText("O arquivo de configuração sumiu")).toBe(
      "O arquivo de configuração sumiu",
    );

    // Direct helper also applies extra redactor if provided
    const withExtra = maskProblemText("Failed with custom_val_999", (s) =>
      s.replace("custom_val_999", "[REDACTED]"),
    );
    expect(withExtra).toBe("Failed with [REDACTED]");
  });

  test("audit event label is registered in both en (audit-words.ts) and pt-BR (pt-BR.json)", () => {
    const enLabel = AUDIT_EVENT_WORDS[REPORT_PROBLEM_EVENT];
    expect(enLabel).toBe("Report a problem");
    expect(enLabel).not.toContain(".");
    expect(enLabel).not.toContain("_");

    const ptBrPath = join(
      import.meta.dir,
      "../../app/src/i18n/locales/pt-BR.json",
    );
    const ptBr = JSON.parse(readFileSync(ptBrPath, "utf8")) as Record<
      string,
      string
    >;
    expect(ptBr[enLabel]).toBe("Relatar um problema");
  });

  test("the real tool constructor offers nothing in a person's chat and one tool in routine or subagent runs", () => {
    const auditStore = { insert: async () => undefined };
    const base = {
      auditStore,
      ownerUserId: "user-1",
      agentId: "bot-1",
    };

    // Attended: with no initiator, and explicitly as a person.
    expect(reportProblemTools(base)).toEqual([]);
    expect(
      reportProblemTools({ ...base, initiator: { kind: "person" } }),
    ).toEqual([]);

    // Unattended: routine, automation, and a subagent under a person's chat.
    const routine = reportProblemTools({
      ...base,
      initiator: { kind: "routine", id: "routine-1" },
    });
    expect(routine.map((tool) => tool.name)).toEqual(["report_problem"]);
    expect(
      reportProblemTools({
        ...base,
        initiator: { kind: "routine", id: "automation:auto-1" },
      }),
    ).toHaveLength(1);
    expect(
      reportProblemTools({
        ...base,
        initiator: { kind: "person" },
        subagent: true,
      }),
    ).toHaveLength(1);
  });

  test("the built tool names the turn's real run id when the loader hands it one", async () => {
    const rows: AuditEventInput[] = [];
    const [tool] = reportProblemTools({
      auditStore: {
        insert: async (event) => {
          rows.push(event);
        },
      },
      ownerUserId: "user-1",
      agentId: "bot-ops",
      initiator: { kind: "routine", id: "routine-1" },
      defaultRunId: "run-from-the-turn",
    });
    await tool.execute({ problem: "The Drive file is gone" });
    expect(rows[0]?.payload).toMatchObject({
      runId: "run-from-the-turn",
      text: "The Drive file is gone",
    });
  });

  test("the real tool records one masked audit row per distinct report and keeps repeats grouped", async () => {
    const rows: AuditEventInput[] = [];
    const [tool] = reportProblemTools({
      auditStore: {
        insert: async (event) => {
          rows.push(event);
        },
      },
      ownerUserId: "user-1",
      agentId: "bot-ops",
      initiator: { kind: "routine", id: "routine-1" },
      redactText: (text) => text.replace(/another-user-secret/g, "[REDACTED]"),
    });

    const fakeToken = ["ghp", "c".repeat(36)].join("_");
    const response = await tool.execute({
      problem: `Slack 403; token ${fakeToken}; another-user-secret`,
    });
    expect(response).toBe(REPORT_PROBLEM_RESPONSE);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: REPORT_PROBLEM_EVENT,
      targetType: "agent",
      targetId: "bot-ops",
      actorUserId: "user-1",
    });
    expect(rows[0]?.payload.text).not.toContain(fakeToken);
    expect(rows[0]?.payload.text).not.toContain("another-user-secret");
    expect(rows[0]?.payload.text).toContain("[REDACTED]");
    expect(rows[0]?.payload).toMatchObject({
      bot: "bot-ops",
      runId: expect.any(String),
      count: 1,
    });

    // The same tool instance is one turn: an identical report must not insert a second row.
    await tool.execute({
      problem: `Slack 403; token ${fakeToken}; another-user-secret`,
    });
    expect(rows).toHaveLength(1);

    // A different problem in the same turn is its own row.
    await tool.execute({ problem: "Google Drive quota exceeded" });
    expect(rows).toHaveLength(2);
  });
});

test("caps distinct reports per run so a looping run cannot flood the audit list", async () => {
  const { createProblemReportHandler, MAX_DISTINCT_REPORTS_PER_RUN } =
    await import("../src/agents/report-problem-core");
  const rows: unknown[] = [];
  const handler = createProblemReportHandler({
    recorder: { record: async (row) => void rows.push(row) },
    ownerUserId: "u1",
    agentId: "a1",
    initiator: { kind: "routine", id: "r1" } as never,
    defaultRunId: "run-cap",
  });
  for (let i = 0; i < MAX_DISTINCT_REPORTS_PER_RUN + 3; i += 1) {
    await handler.report({ problem: `tool ${i} broke` });
  }
  expect(rows.length).toBe(MAX_DISTINCT_REPORTS_PER_RUN);
  await handler.report({ problem: "another run", runId: "run-2" });
  expect(rows.length).toBe(MAX_DISTINCT_REPORTS_PER_RUN + 1);
});
