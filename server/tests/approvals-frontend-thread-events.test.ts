import { expect, test } from "bun:test";
import type { ApprovalStore } from "../src/approvals/types";
import { createServerApprovalService } from "../src/approvals/wiring";

/*
 * #199: the browser's computer request read the thread journal through `getThreadEvents`, whose
 * implementation calls `this.getThread`. The method was handed to `savedToolCall` unbound, so every
 * command failed with `undefined is not an object (evaluating 'this.getThread')` before the computer
 * was asked. The fake here uses the same `this.getThread` shape; it fails if the binding is lost.
 */

const args = { command: "pwd && git status" };
const snapshot = {
  runId: "run-199",
  threadId: "thread-199",
  toolCallId: "call-199",
  toolName: "computer_run_command",
  args,
  messages: [
    {
      id: "assistant",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "call-199",
          type: "function",
          function: {
            name: "computer_run_command",
            arguments: JSON.stringify(args),
          },
        },
      ],
    },
  ],
  state: {},
  context: [],
  forwardedProps: {},
};

test("the computer request reads the thread events with the local intelligence object", async () => {
  const executed: unknown[] = [];
  const runs: (string | undefined)[] = [];
  const intelligence = {
    async getThread(params: { threadId: string; userId: string }) {
      return {
        id: params.threadId,
        userId: params.userId,
        agentId: "bot-199",
      };
    },
    async getThreadMessages() {
      return { messages: snapshot.messages };
    },
    async getThreadEvents(params: { threadId: string; userId: string }) {
      await this.getThread(params);
      return { events: [] };
    },
  };
  const service = createServerApprovalService({
    storedApprovals: {} as ApprovalStore,
    config: { keyEncryptionKey: "x".repeat(44) },
    deliveryLocale: "pt-BR",
    sourceForCoordinationRun: async () => null,
    agentProfileStore: {
      get: async () => ({ name: "Bot" }),
    } as never,
    actorFor: async () => ({ id: "owner", role: "user" }),
    database: {} as never,
    authoriseQuestion: async () => {},
    routineIntelligence: intelligence as never,
    threadAgentId: async () => "bot-199",
    approvalComputerTools: async (
      _owner: string,
      _bot: string,
      _initiator: unknown,
      runId?: string,
    ) => {
      runs.push(runId);
      return [
        {
          definition: {
            name: "computer_run_command",
            description: "Run a command.",
            parameters: {},
          },
          execute: async (value: unknown) => {
            executed.push(value);
            return "pwd output\nclean";
          },
        },
      ] as never;
    },
    review: undefined as never,
    notify: async () => {},
  });

  await expect(
    service.frontendAction("owner", "bot-199", snapshot as never),
  ).resolves.toBe("pwd output\nclean");
  expect(executed).toEqual([args]);
  /*
   * #206: the frontend/approval computer path is where a chat command actually runs. Without the
   * run id the command environment has no TURNO_RUN_TOKEN_FILE, and `gh` starts signed out.
   */
  expect(runs).toEqual([snapshot.runId]);
});
