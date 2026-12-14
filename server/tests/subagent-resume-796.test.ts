import { describe, expect, test } from "bun:test";
import {
  canAutoResume,
  classifySubagentFailure,
  formatSubagentContinuePrompt,
  formatSubagentStoppedMessage,
  readSubagentResult,
  SUBAGENT_MAX_AUTO_RESUMES,
} from "../../shared/subagent";

describe("#796 durable subagent resume rules", () => {
  test("classifies rate limit, inactivity, crash, and generic errors", () => {
    expect(classifySubagentFailure("HTTP 429 Too Many Requests")).toBe(
      "rate_limit",
    );
    expect(classifySubagentFailure("Provider rate limit exceeded")).toBe(
      "rate_limit",
    );
    expect(
      classifySubagentFailure("subagente parado sem progresso há 5 min"),
    ).toBe("inactivity");
    expect(classifySubagentFailure("Process exited with SIGKILL")).toBe(
      "crash",
    );
    expect(classifySubagentFailure("ECONNRESET socket hang up")).toBe("crash");
    expect(classifySubagentFailure("Invalid JSON argument")).toBe("error");
  });

  test("canAutoResume respects status, autoResume flag, and maxResumes cap (default 2)", () => {
    expect(SUBAGENT_MAX_AUTO_RESUMES).toBe(2);
    expect(
      canAutoResume({
        status: "interrupted",
        autoResume: true,
        resumeCount: 0,
        maxResumes: 2,
      }),
    ).toBe(true);
    expect(
      canAutoResume({
        status: "interrupted",
        autoResume: true,
        resumeCount: 1,
        maxResumes: 2,
      }),
    ).toBe(true);
    expect(
      canAutoResume({
        status: "interrupted",
        autoResume: true,
        resumeCount: 2,
        maxResumes: 2,
      }),
    ).toBe(false);
    expect(
      canAutoResume({
        status: "interrupted",
        autoResume: false,
        resumeCount: 0,
        maxResumes: 2,
      }),
    ).toBe(false);
    expect(
      canAutoResume({
        status: "completed",
        autoResume: true,
        resumeCount: 0,
        maxResumes: 2,
      }),
    ).toBe(false);
  });

  test("continue prompt keeps same workspace, last step, partial output, and forbids repeating completed work", () => {
    const prompt = formatSubagentContinuePrompt({
      task: "Audit Q4 invoices",
      answerWanted: "Total overdue amount",
      lastStep: "read_invoice",
      partialOutput: "Checked 12 of 20 invoices so far.",
      workspaceDir: "/workspace/audit-q4",
      interruptReason: "restart",
      resumeCount: 1,
      instruction: "Finish the remaining 8 invoices",
    });
    expect(prompt).toContain("/workspace/audit-q4");
    expect(prompt).toContain("resume #1");
    expect(prompt).toContain("Do NOT repeat steps already completed");
    expect(prompt).toContain("Last recorded step: read_invoice");
    expect(prompt).toContain("Checked 12 of 20 invoices so far.");
    expect(prompt).toContain("Finish the remaining 8 invoices");
  });

  test("stopped message clearly starts with 'parou:' and names the reason", () => {
    expect(formatSubagentStoppedMessage("crash", "SIGKILL")).toBe(
      "parou: falha inesperada do processo (SIGKILL)",
    );
    expect(formatSubagentStoppedMessage("rate_limit")).toBe(
      "parou: limite de uso do provedor",
    );
  });

  test("readSubagentResult remains backwards compatible with #787 cards and carries optional subagentRunId", () => {
    const ok = readSubagentResult(
      JSON.stringify({
        answer: "Done",
        threadId: "t-1",
        steps: 3,
        subagentRunId: "sr-1",
        resumedCount: 1,
      }),
    );
    expect(ok).toEqual({
      answer: "Done",
      threadId: "t-1",
      steps: 3,
      subagentRunId: "sr-1",
      resumedCount: 1,
    });
  });

  test("end-to-end state machine simulation: restart resumes, 2 crashes stop with 'parou:', rate limit retries, isolation by parentThreadId", () => {
    type RunState = {
      id: string;
      ownerUserId: string;
      parentThreadId: string;
      threadId: string;
      workspaceDir: string;
      status: "running" | "interrupted" | "completed" | "failed";
      interruptReason: "restart" | "crash" | "rate_limit" | null;
      resumeCount: number;
      maxResumes: number;
      autoResume: boolean;
      finalAnswer: string | null;
    };

    const runs = new Map<string, RunState>();
    const createRun = (
      id: string,
      ownerUserId: string,
      parentThreadId: string,
    ) => {
      const r: RunState = {
        id,
        ownerUserId,
        parentThreadId,
        threadId: `sub-thread-${id}`,
        workspaceDir: `/workspace/${id}`,
        status: "running",
        interruptReason: null,
        resumeCount: 0,
        maxResumes: 2,
        autoResume: true,
        finalAnswer: null,
      };
      runs.set(id, r);
      return r;
    };

    const getScoped = (
      ownerUserId: string,
      parentThreadId: string,
      id: string,
    ) => {
      const r = runs.get(id);
      if (
        !r ||
        r.ownerUserId !== ownerUserId ||
        r.parentThreadId !== parentThreadId
      ) {
        return null;
      }
      return r;
    };

    // 1. Restart mid-run -> marked interrupted ('restart') -> resumes in same threadId & workspaceDir -> completes.
    const r1 = createRun("r1", "alice", "parent-A");
    r1.status = "interrupted";
    r1.interruptReason = "restart";
    expect(canAutoResume(r1)).toBe(true);
    r1.resumeCount += 1;
    r1.status = "completed";
    r1.finalAnswer = "Relatório pronto";
    expect(r1.threadId).toBe("sub-thread-r1");
    expect(r1.workspaceDir).toBe("/workspace/r1");
    // Completed run is not re-executed.
    expect(canAutoResume(r1)).toBe(false);

    // 2. Crash twice -> reaches cap (2) -> stops with clear 'parou:' message.
    const r2 = createRun("r2", "alice", "parent-A");
    r2.status = "interrupted";
    r2.interruptReason = "crash";
    r2.resumeCount = 2;
    expect(canAutoResume(r2)).toBe(false);
    const stopped = formatSubagentStoppedMessage(r2.interruptReason, "SIGKILL");
    expect(stopped.startsWith("parou:")).toBe(true);

    // 3. Rate limit -> retryable while resumeCount < maxResumes.
    const r3 = createRun("r3", "alice", "parent-A");
    r3.status = "interrupted";
    r3.interruptReason = classifySubagentFailure("HTTP 429 rate limit");
    expect(r3.interruptReason).toBe("rate_limit");
    expect(canAutoResume(r3)).toBe(true);

    // 4. Another conversation cannot see or continue r1/r2/r3.
    expect(getScoped("alice", "parent-B", "r1")).toBeNull();
    expect(getScoped("bob", "parent-A", "r1")).toBeNull();
    expect(getScoped("alice", "parent-A", "r1")?.id).toBe("r1");
  });
});
