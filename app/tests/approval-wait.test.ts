import { expect, test } from "bun:test";
import { approvalWaitOf } from "@/lib/copilot/approval-wait";

// The bridge's 409 body, as server/src/agents/hermes-run-routes.ts passes it on, and the AG-UI
// client's message for a failed response: `HTTP <status>: <body>`.
const body = {
  error: "The agent is waiting for an approval in another conversation.",
  code: "waiting_for_approval",
  threadId: "thread-42",
};

test("lê a conversa em que o agente espera a aprovação, do erro HTTP 409", () => {
  const error = new Error(`HTTP 409: ${JSON.stringify(body)}`);
  expect(approvalWaitOf(error)).toEqual({ threadId: "thread-42" });
});

test("aceita a mensagem de erro como texto puro", () => {
  expect(approvalWaitOf(`HTTP 409: ${JSON.stringify(body)}`)).toEqual({
    threadId: "thread-42",
  });
});

test("outro 409 não vira espera por aprovação", () => {
  const busy = `HTTP 409: ${JSON.stringify({ error: "busy", code: "profile_busy" })}`;
  expect(approvalWaitOf(new Error(busy))).toBeNull();
});

test("o 409 sem conversa cai na mensagem genérica", () => {
  const noThread = `HTTP 409: ${JSON.stringify({ code: "waiting_for_approval" })}`;
  expect(approvalWaitOf(new Error(noThread))).toBeNull();
});

test("erro sem corpo JSON, ou corpo que não é JSON, não é espera", () => {
  expect(approvalWaitOf(new Error("Failed to fetch"))).toBeNull();
  expect(approvalWaitOf(new Error("HTTP 409: {not json"))).toBeNull();
  expect(approvalWaitOf(undefined)).toBeNull();
});
