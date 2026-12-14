import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import {
  type AuditInitiator,
  type AuditStore,
  PERSON_INITIATOR,
  recordAuditEvent,
} from "../audit";
import {
  createProblemReportHandler,
  isUnattendedProblemReportRun,
  REPORT_PROBLEM_DESCRIPTION,
  REPORT_PROBLEM_TOOL,
} from "./report-problem-core";

const reportProblemSchema = z.object({
  problem: z
    .string()
    .min(1)
    .describe(
      "Short description of what broke (tool name, error, or missing capability). Never include secrets, tokens, passwords, keys, or file contents.",
    ),
});

/**
 * Builds the `report_problem` tool for unattended runs (routines, check-ins, goals, automations,
 * subagents). Returns an empty array in attended user chats so the tool is never offered when a
 * person is present.
 */
export function reportProblemTools(options: {
  auditStore: AuditStore;
  ownerUserId: string;
  agentId: string;
  initiator?: AuditInitiator;
  subagent?: boolean;
  defaultRunId?: string;
  redactText?: (text: string) => string;
}): GrantedTool[] {
  if (
    !isUnattendedProblemReportRun({
      initiator: options.initiator,
      subagent: options.subagent,
    })
  ) {
    return [];
  }

  const initiator = options.initiator ?? PERSON_INITIATOR;
  const handler = createProblemReportHandler({
    recorder: {
      record: (event) => recordAuditEvent(options.auditStore, event),
    },
    ownerUserId: options.ownerUserId,
    agentId: options.agentId,
    initiator,
    defaultRunId: options.defaultRunId,
    redactText: options.redactText,
  });

  return [
    {
      name: REPORT_PROBLEM_TOOL,
      ref: `lifecycle/${REPORT_PROBLEM_TOOL}`,
      description: REPORT_PROBLEM_DESCRIPTION,
      parameters: reportProblemSchema,
      initiator,
      reads: true,
      async execute(args: unknown) {
        const parsed = reportProblemSchema.safeParse(args);
        const problem = parsed.success
          ? parsed.data.problem
          : typeof args === "string" && args.trim()
            ? args.trim()
            : "Unspecified problem reported";
        /*
         * The tool instance is built once per turn with that turn's run id (see `index.ts`), so
         * repeated reports from this instance group under the real execution. A caller that builds
         * it without one gets a minted per-turn id instead.
         */
        const outcome = await handler.report({ problem });
        return outcome.response;
      },
    },
  ];
}
