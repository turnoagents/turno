import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import type { ApprovalGate } from "../approvals/types";

/**
 * What a vertical owns: tools a Bot may be offered, the approved-action execution for those tools,
 * and one read for the screen that shows its records. Everything here is generic; a namespace adds a
 * definition to `verticals/index.ts` and a `vertical.yaml` to its package, and the server's
 * `index.ts` does not name it.
 */
export type VerticalFollowupRecord = {
  id: string;
  verticalId: string;
  leadId: string;
  leadName: string;
  vehicle: string;
  message: string;
  status: string;
  /** The person who decided, where the approval execution could tell us; null otherwise. */
  approvedBy: string | null;
  approvedByName: string | null;
  approvedAt: string;
  threadId?: string | null;
  runId?: string | null;
  toolCallId?: string | null;
};

export type VerticalFollowupInput = {
  verticalId: string;
  leadId: string;
  leadName: string;
  vehicle: string;
  message: string;
  status: string;
  approvedBy: string | null;
  threadId?: string | null;
  runId?: string | null;
  toolCallId?: string | null;
};

export type VerticalFollowupStore = {
  record(input: VerticalFollowupInput): Promise<void>;
  /** The newest follow-up for each named lead, keyed by lead id. */
  lastFor(
    verticalId: string,
    leadIds: readonly string[],
  ): Promise<Map<string, VerticalFollowupRecord>>;
  list(verticalId: string): Promise<VerticalFollowupRecord[]>;
};

export type VerticalLeadView = {
  id: string;
  name: string;
  vehicle: string;
  channel: string;
  lastContactAt: string;
  daysSinceContact: number;
  inactive: boolean;
  lastFollowup: {
    message: string;
    approvedBy: string | null;
    approvedByName: string | null;
    approvedAt: string;
  } | null;
};

export type VerticalLeadsView = {
  vertical: string;
  generatedAt: string;
  leads: VerticalLeadView[];
};

export type VerticalToolInput = {
  botId: string;
  actorId: string;
  approvalGate: ApprovalGate;
  /**
   * Who decided an approval, read from the execution authority or from the approved-action permit.
   * Undefined where the action runs outside a decision that can name the person; the record stores
   * null rather than borrowing the requester's id.
   */
  decidedBy: () => string | undefined;
  packageDirectory: string;
  followups: VerticalFollowupStore;
  /** The clock the list tool reads the fixture against; injected for a deterministic test. */
  now?: () => Date;
};

export type VerticalApprovalInput = {
  ref: string;
  args: Record<string, unknown>;
  botId: string;
  actorId: string;
  approvalGate: ApprovalGate;
  decidedBy?: string;
  packageDirectory: string;
  followups: VerticalFollowupStore;
};

export type VerticalDefinition = {
  id: string;
  tools(input: VerticalToolInput): GrantedTool[];
  /**
   * The tools this package publishes to the Platform MCP server, before any Bot is known.
   *
   * `tools` answers for one Bot and returns nothing for a package that Bot does not belong to. The
   * MCP server lists its tools before a run exists, at the Hermes client's `tools/list`, so it needs
   * the package's own catalog. Execution still resolves the real Bot from the signed run and calls
   * `tools`; this is only what is offered.
   */
  catalog(input: Omit<VerticalToolInput, "botId">): GrantedTool[];
  executeApproval(
    input: VerticalApprovalInput,
  ): Promise<{ text: string; isError: boolean } | null>;
  read(input: {
    packageDirectory: string;
    followups: VerticalFollowupStore;
    now: Date;
  }): Promise<VerticalLeadsView | null>;
};

/** The package-owned declaration every vertical reads beside its `agents.yaml`. */
export type VerticalPackageConfig = {
  id: string;
  botId: string;
  leadsFile: string;
};
