import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import {
  type ApprovalPermit,
  ApprovalRefusedError,
  currentApprovalContext,
} from "../../approvals/types";
import type { VerticalApprovalInput, VerticalToolInput } from "../types";
import { inactiveLeads, loadLeads } from "./leads";

/**
 * The demo dealership's two tools.
 *
 * THE READ IS ORDINARY. It only sees the package's fixture and never asks.
 *
 * THE WRITE IS NOT. `requiresApproval` on the candidate makes every call ask, before a saved allow,
 * "always allow here" or a conversation answer can decide it. The tool is executed by the server
 * (a built-in Bot, or the headless middleware for a remote one), so there is no endpoint a caller
 * can reach around the gate: the only way to the row is an approval the server itself carried out.
 * The row says `approved_for_send`; nothing here sends anything.
 */
export const LIST_TOOL_NAME = "list_inactive_leads";
export const REGISTER_TOOL_NAME = "register_followup";
export const LIST_TOOL_REF = "revenda/list_inactive_leads";
export const REGISTER_TOOL_REF = "revenda/register_followup";
export const REVENDA_VERTICAL_ID = "revenda";

const listParameters = z.object({});

const registerParameters = z.object({
  leadId: z
    .string()
    .trim()
    .min(1)
    .describe("The lead's id, exactly as list_inactive_leads returned it."),
  message: z
    .string()
    .trim()
    .min(1)
    .max(2_000)
    .describe(
      "The follow-up message to record for this lead. It is recorded as approved for sending; it is never sent.",
    ),
});

export function revendaTools(
  options: VerticalToolInput & { leadsFile: string },
): GrantedTool[] {
  const leads = loadLeads(options.packageDirectory, options.leadsFile);
  if (leads.length === 0) return [];

  const list: GrantedTool = {
    name: LIST_TOOL_NAME,
    ref: LIST_TOOL_REF,
    audience: "owner",
    description:
      "List the leads whose last contact is 30 days old or more, most stale first, with the " +
      "vehicle they asked about and the channel they used. Read this before choosing a follow-up.",
    parameters: listParameters,
    reads: true,
    execute: async () => {
      const inactive = inactiveLeads(leads, options.now?.() ?? new Date());
      return JSON.stringify({
        count: inactive.length,
        leads: inactive.map((lead) => ({
          id: lead.id,
          name: lead.name,
          vehicle: lead.vehicle,
          lastContactAt: lead.lastContactAt,
          daysSinceContact: lead.daysSinceContact,
          channel: lead.channel,
        })),
      });
    },
  };

  const register: GrantedTool = {
    name: REGISTER_TOOL_NAME,
    ref: REGISTER_TOOL_REF,
    audience: "owner",
    description:
      "Record a follow-up message for one lead as approved for sending. The person must approve " +
      "it first; nothing is sent by this tool. Never call it to show a draft: call it once, when " +
      "the person has asked for the follow-up.",
    parameters: registerParameters,
    execute: async (args) => {
      const parsed = registerParameters.safeParse(args);
      if (!parsed.success)
        return "The follow-up was not recorded: name the lead and the message.";

      const lead = leads.find(
        (candidate) => candidate.id === parsed.data.leadId,
      );
      if (!lead)
        return `The follow-up was not recorded: there is no lead with id ${parsed.data.leadId}.`;

      const continuation = currentApprovalContext();
      let permit: ApprovalPermit | undefined;
      try {
        permit = await options.approvalGate({
          actorId: options.actorId,
          botId: options.botId,
          toolRef: REGISTER_TOOL_REF,
          effect: "send",
          scope: lead.name,
          args: {
            leadId: lead.id,
            message: parsed.data.message,
          },
          target: {
            leadId: lead.id,
            leadName: lead.name,
            vehicle: lead.vehicle,
          },
          // The person's answer is the only way through, every time.
          requiresApproval: true,
          ...(continuation ? { continuation } : {}),
        });
      } catch (error) {
        if (error instanceof ApprovalRefusedError)
          return `The follow-up was not recorded: ${error.message}`;
        // A pending approval suspends the run through the normal AG-UI interrupt.
        throw error;
      }

      // An approval already answered for this exact action: the row exists, so do not write it
      // twice. The result is replayed to the model instead.
      if (permit && permit.replay !== undefined)
        return typeof permit.replay === "string"
          ? permit.replay
          : JSON.stringify(permit.replay);

      // The decider, not the requester. A live permit names them; a resumed execution has it in the
      // approval authority. Neither is invented: if both are absent the column stays null.
      const approvedBy = permit?.decidedBy ?? options.decidedBy() ?? null;
      await options.followups.record({
        verticalId: REVENDA_VERTICAL_ID,
        leadId: lead.id,
        leadName: lead.name,
        vehicle: lead.vehicle,
        message: parsed.data.message,
        status: "approved_for_send",
        approvedBy,
        ...(continuation
          ? {
              threadId: continuation.threadId,
              runId: continuation.runId,
              toolCallId: continuation.toolCallId,
            }
          : {}),
      });
      const answer = `Follow-up recorded as approved for sending: ${lead.name} — ${lead.vehicle}. Nothing was sent.`;
      // On a call that was already approved and is being carried out now, this saves the result and
      // closes the approval. On a plain allowed call it is absent.
      if (permit) await permit.complete(answer);
      return answer;
    },
  };

  return [list, register];
}

/** Carry out one approved action for this vertical, or null when the ref is not ours. */
export async function executeRevendaApproval(
  input: VerticalApprovalInput & { leadsFile: string },
): Promise<{ text: string; isError: boolean } | null> {
  if (!input.ref.startsWith(`${REVENDA_VERTICAL_ID}/`)) return null;
  const tool = revendaTools({
    botId: input.botId,
    actorId: input.actorId,
    approvalGate: input.approvalGate,
    decidedBy: () => input.decidedBy,
    packageDirectory: input.packageDirectory,
    leadsFile: input.leadsFile,
    followups: input.followups,
  }).find((candidate) => candidate.ref === input.ref);
  if (!tool)
    return {
      text: "That follow-up tool is no longer available.",
      isError: true,
    };
  try {
    return { text: await tool.execute(input.args), isError: false };
  } catch (error) {
    if (error instanceof ApprovalRefusedError)
      return { text: error.message, isError: true };
    throw error;
  }
}
