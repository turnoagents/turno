/**
 * Measures the exact size (characters and cl100k_base tokens via server/src/knowledge/chunk.ts)
 * of the first-turn LLM request assembled by Turno's production prompt/tool pipeline, WITHOUT
 * calling any LLM provider.
 *
 * Usage:
 *   bun run server/scripts/medir-primeiro-turno.ts [--json]
 *
 * Covers the 3 benchmark scenarios from task 136:
 *   1. New agent, no memories, no skills, empty chat (attended)
 *   2. Agent with 60 memories, 13 skills, 5 connected apps (attended)
 *   3. Routine trigger of the same agent (unattended, mode="routine")
 */

import {
  computerGuidance,
  configureGuidance,
  currentTimeTurnNote,
  frameworkGuidance,
  modelGuidance,
  promptSection,
  ROLE_SCOPE_GUIDANCE,
  type RunMode,
  runModeGuidance,
  todayGuidance,
  workingGuidance,
} from "@openbot/shared/bot-prompt";
import { checklistNotice } from "@openbot/shared/run-notices";
import { firingChecklist } from "@openbot/toolkit/firing-checklist";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import { reportProblemTools } from "../src/agents/report-problem-tool";
import type { AuditStore } from "../src/audit";
import {
  selfAddressGuidance,
  standingInstructionsGuidance,
} from "../src/copilot";
import { countTokens } from "../src/knowledge/chunk";
import { type QuotableMemory, quoteMemoryContext } from "../src/memory/search";
import { listTools as listBuiltinRoutineTools } from "../src/plugins/builtin-routines";
import { clockTools } from "../src/plugins/clock-tool";
import {
  skillHintGuidance,
  skillIndexGuidance,
} from "../src/plugins/skill-index";
import { skillReadTools } from "../src/plugins/skill-read-tools";
import { grantedToolGuidance } from "../src/plugins/tools";
import { UNTRUSTED_GUIDANCE } from "../src/untrusted-content";

type MeasuredBlock = {
  label: string;
  chars: number;
  tokens: number;
  cacheClass: "stable" | "volatile-in-turn" | "per-message";
};

type MeasuredTool = {
  name: string;
  group: string;
  chars: number;
  tokens: number;
};

type CaseReport = {
  id: string;
  title: string;
  systemSections: MeasuredBlock[];
  toolsSummary: {
    count: number;
    totalChars: number;
    totalTokens: number;
    byGroup: Array<{
      group: string;
      count: number;
      chars: number;
      tokens: number;
    }>;
    topLargest: MeasuredTool[];
  };
  memories: {
    inputCount: number;
    chars: number;
    tokens: number;
  };
  skills: {
    skillCount: number;
    indexChars: number;
    indexTokens: number;
    hintsChars: number;
    hintsTokens: number;
  };
  volatileTurnContext: {
    chars: number;
    tokens: number;
    sections: MeasuredBlock[];
  };
  conversationMessage: {
    chars: number;
    tokens: number;
  };
  totals: {
    systemChars: number;
    systemTokens: number;
    toolsChars: number;
    toolsTokens: number;
    turnPayloadChars: number;
    turnPayloadTokens: number;
    grandTotalChars: number;
    grandTotalTokens: number;
    cacheStableTokens: number;
    cacheBreakingTokens: number;
  };
};

function measure(
  label: string,
  text: string,
  cacheClass: MeasuredBlock["cacheClass"],
): MeasuredBlock {
  return {
    label,
    chars: text.length,
    tokens: text.length === 0 ? 0 : countTokens(text),
    cacheClass,
  };
}

function parseXmlSectionName(section: string, fallback: string): string {
  const match = /^<([a-z0-9_]+)>/i.exec(section.trim());
  return match?.[1] ?? fallback;
}

function buildIdentityGuidance(
  name: string,
  title: string,
  framework: string,
): string {
  return [
    selfAddressGuidance(name),
    `Your role title is "${title}".`,
    frameworkGuidance(framework),
  ]
    .filter(Boolean)
    .join("\n\n");
}

function buildRepresentativeAppTools(appKey: string): GrantedTool[] {
  const schemas: Record<
    string,
    Array<{ name: string; description: string; params: z.ZodType }>
  > = {
    gmail: [
      {
        name: "gmail__list_messages",
        description:
          "Search and list Gmail messages matching a Gmail query string, returning message IDs, thread IDs, subjects, senders, and snippets.",
        params: z.object({
          query: z.string().optional().describe("Gmail search query"),
          maxResults: z.number().int().min(1).max(100).optional(),
          labelIds: z.array(z.string()).optional(),
          includeSpamTrash: z.boolean().optional(),
        }),
      },
      {
        name: "gmail__get_message",
        description:
          "Retrieve the full headers, body, and attachment metadata for a specific Gmail message by ID.",
        params: z.object({
          messageId: z.string().describe("Gmail message ID"),
          format: z.enum(["full", "metadata", "minimal"]).optional(),
        }),
      },
      {
        name: "gmail__send_email",
        description:
          "Send an email via Gmail to one or more recipients with optional CC, BCC, subject, plain-text or HTML body, and thread reply headers.",
        params: z.object({
          to: z.array(z.string()),
          cc: z.array(z.string()).optional(),
          bcc: z.array(z.string()).optional(),
          subject: z.string(),
          body: z.string(),
          threadId: z.string().optional(),
        }),
      },
      {
        name: "gmail__create_draft",
        description: "Save a draft email in the user's Gmail Drafts folder.",
        params: z.object({
          to: z.array(z.string()),
          subject: z.string(),
          body: z.string(),
          threadId: z.string().optional(),
        }),
      },
      {
        name: "gmail__modify_labels",
        description: "Add or remove Gmail labels on a message or thread.",
        params: z.object({
          messageId: z.string(),
          addLabelIds: z.array(z.string()).optional(),
          removeLabelIds: z.array(z.string()).optional(),
        }),
      },
      {
        name: "gmail__list_labels",
        description: "List all system and user-defined Gmail labels.",
        params: z.object({}),
      },
    ],
    "google-calendar": [
      {
        name: "google-calendar__list_events",
        description:
          "List calendar events within a time window with optional search query and calendar ID.",
        params: z.object({
          calendarId: z.string().optional(),
          timeMin: z.string(),
          timeMax: z.string(),
          q: z.string().optional(),
          singleEvents: z.boolean().optional(),
        }),
      },
      {
        name: "google-calendar__create_event",
        description:
          "Create a new Google Calendar event with title, start/end timestamps, attendees, location, and description.",
        params: z.object({
          calendarId: z.string().optional(),
          summary: z.string(),
          description: z.string().optional(),
          start: z.string(),
          end: z.string(),
          attendees: z.array(z.string()).optional(),
          location: z.string().optional(),
        }),
      },
      {
        name: "google-calendar__update_event",
        description: "Update fields on an existing Google Calendar event.",
        params: z.object({
          calendarId: z.string().optional(),
          eventId: z.string(),
          summary: z.string().optional(),
          start: z.string().optional(),
          end: z.string().optional(),
          description: z.string().optional(),
        }),
      },
      {
        name: "google-calendar__delete_event",
        description: "Delete a Google Calendar event by ID.",
        params: z.object({
          calendarId: z.string().optional(),
          eventId: z.string(),
        }),
      },
      {
        name: "google-calendar__find_free_slots",
        description:
          "Query free/busy availability across one or more calendars within a time range.",
        params: z.object({
          calendarIds: z.array(z.string()),
          timeMin: z.string(),
          timeMax: z.string(),
          durationMinutes: z.number().int().min(5).optional(),
        }),
      },
    ],
    "google-drive": [
      {
        name: "google-drive__search_files",
        description:
          "Search Google Drive files by name, MIME type, folder, or full-text query.",
        params: z.object({
          query: z.string(),
          mimeType: z.string().optional(),
          pageSize: z.number().int().min(1).max(100).optional(),
        }),
      },
      {
        name: "google-drive__read_file",
        description:
          "Read the text content of a Google Doc, Sheet, or plain-text file from Google Drive.",
        params: z.object({
          fileId: z.string(),
          exportMimeType: z.string().optional(),
        }),
      },
      {
        name: "google-drive__create_file",
        description:
          "Create a new file or folder in Google Drive with initial content.",
        params: z.object({
          name: z.string(),
          mimeType: z.string(),
          parentId: z.string().optional(),
          content: z.string().optional(),
        }),
      },
      {
        name: "google-drive__share_file",
        description:
          "Grant view, comment, or edit permissions on a Google Drive file.",
        params: z.object({
          fileId: z.string(),
          email: z.string(),
          role: z.enum(["reader", "commenter", "writer"]),
        }),
      },
      {
        name: "google-drive__list_comments",
        description: "List open and resolved comment threads on a Drive file.",
        params: z.object({
          fileId: z.string(),
          includeDeleted: z.boolean().optional(),
        }),
      },
    ],
    slack: [
      {
        name: "slack__list_channels",
        description:
          "List public and private Slack channels the user has access to.",
        params: z.object({
          types: z.string().optional(),
          limit: z.number().int().min(1).max(200).optional(),
        }),
      },
      {
        name: "slack__read_history",
        description:
          "Fetch recent messages from a Slack channel or thread by channel ID and optional thread timestamp.",
        params: z.object({
          channel: z.string(),
          threadTs: z.string().optional(),
          limit: z.number().int().min(1).max(100).optional(),
        }),
      },
      {
        name: "slack__post_message",
        description:
          "Post a message to a Slack channel or reply inside an existing thread.",
        params: z.object({
          channel: z.string(),
          text: z.string(),
          threadTs: z.string().optional(),
        }),
      },
      {
        name: "slack__search_messages",
        description:
          "Search Slack messages across channels using Slack search syntax.",
        params: z.object({
          query: z.string(),
          count: z.number().int().min(1).max(50).optional(),
        }),
      },
      {
        name: "slack__add_reaction",
        description: "Add an emoji reaction to a Slack message.",
        params: z.object({
          channel: z.string(),
          timestamp: z.string(),
          name: z.string(),
        }),
      },
    ],
    linear: [
      {
        name: "linear__list_issues",
        description:
          "Filter and list Linear issues by team, assignee, state, cycle, or priority.",
        params: z.object({
          teamKey: z.string().optional(),
          assignee: z.string().optional(),
          state: z.string().optional(),
          priority: z.number().int().min(0).max(4).optional(),
          limit: z.number().int().min(1).max(100).optional(),
        }),
      },
      {
        name: "linear__get_issue",
        description:
          "Get full details, description, comments, and relations for a Linear issue.",
        params: z.object({
          issueId: z.string(),
        }),
      },
      {
        name: "linear__create_issue",
        description:
          "Create a new Linear issue in a team with title, description, priority, labels, and assignee.",
        params: z.object({
          teamId: z.string(),
          title: z.string(),
          description: z.string().optional(),
          priority: z.number().int().min(0).max(4).optional(),
          assigneeId: z.string().optional(),
          labelIds: z.array(z.string()).optional(),
        }),
      },
      {
        name: "linear__update_issue",
        description:
          "Update state, assignee, priority, or description of an existing Linear issue.",
        params: z.object({
          issueId: z.string(),
          stateId: z.string().optional(),
          assigneeId: z.string().optional(),
          priority: z.number().int().min(0).max(4).optional(),
          description: z.string().optional(),
        }),
      },
      {
        name: "linear__add_comment",
        description: "Add a markdown comment to a Linear issue.",
        params: z.object({
          issueId: z.string(),
          body: z.string(),
        }),
      },
    ],
  };

  return (schemas[appKey] ?? []).map((item) => ({
    name: item.name,
    ref: `${appKey}/${item.name}`,
    description: item.description,
    parameters: item.params,
    execute: async () => "ok",
  }));
}

function buildRepresentativeMemories(count: number): QuotableMemory[] {
  const items: QuotableMemory[] = [];
  for (let i = 1; i <= count; i += 1) {
    const essential = i <= 20;
    items.push({
      id: `mem_${String(i).padStart(3, "0")}`,
      sourceId: null,
      essential,
      provenance: essential ? "user_explicit" : "conversation_extracted",
      content: essential
        ? `User preference #${i}: Always respond concisely in Portuguese (pt-BR), highlight blockers first, and verify dates in America/Sao_Paulo timezone before scheduling meetings or sending external updates.`
        : `Historical project note #${i}: Quarter ${((i - 1) % 4) + 1} milestone review with team lead covered rollout checklist, API latency targets (<180ms p95), and follow-up action items tracked in Linear and Google Drive.`,
    });
  }
  return items;
}

function buildRepresentativeSkills(count: number) {
  const templates = [
    [
      "daily-brief",
      "Daily Morning Brief",
      "Compile unread priority emails, today's calendar events, and overdue Linear tasks into a concise morning summary.",
    ],
    [
      "meeting-prep",
      "Meeting Preparation",
      "Gather attendee context, recent email threads, and linked Drive docs 30 minutes before an upcoming calendar meeting.",
    ],
    [
      "weekly-kpi-digest",
      "Weekly KPI Digest",
      "Summarize weekly revenue, retention, and incident metrics from spreadsheets and post a structured update to Slack.",
    ],
    [
      "pr-triage",
      "Pull Request Triage",
      "Review open pull requests, flag stale reviews, and link related Linear tickets for engineering standup.",
    ],
    [
      "customer-escalation",
      "Customer Escalation Response",
      "Draft an empathetic incident response email and create a high-priority follow-up ticket with reproduction steps.",
    ],
    [
      "invoice-reconciliation",
      "Invoice Reconciliation",
      "Cross-check incoming vendor PDFs in Gmail against the monthly budget sheet and flag discrepancies.",
    ],
    [
      "onboarding-checklist",
      "New Hire Onboarding",
      "Coordinate welcome messages, calendar intros, and access requests for new team members.",
    ],
    [
      "release-notes",
      "Release Notes Drafting",
      "Turn completed Linear issues from the current cycle into customer-facing changelog entries in English and pt-BR.",
    ],
    [
      "travel-itinerary",
      "Travel Itinerary Builder",
      "Extract flight confirmations and hotel bookings from Gmail and build a chronological day-by-day schedule.",
    ],
    [
      "contract-review",
      "Contract Redline Summary",
      "Extract renewal dates, notice periods, and liability caps from vendor contracts in Google Drive.",
    ],
    [
      "sales-follow-up",
      "Sales Call Follow-Up",
      "Summarize discovery call notes, draft a personalized follow-up email, and schedule a reminder for next week.",
    ],
    [
      "incident-postmortem",
      "Incident Postmortem",
      "Build a blameless timeline from Slack incident channels with root cause and preventive action items.",
    ],
    [
      "quarterly-okr-check",
      "Quarterly OKR Check-in",
      "Collect progress metrics across project docs and highlight at-risk key results ahead of leadership review.",
    ],
  ] as const;

  return Array.from({ length: count }, (_, idx) => {
    const [slug, title, summary] = templates[idx % templates.length] as [
      string,
      string,
      string,
    ];
    return {
      slug: idx < templates.length ? slug : `${slug}-${idx + 1}`,
      title,
      summary,
    };
  });
}

function serializeToolSchema(tool: {
  name: string;
  description: string;
  parameters: unknown;
}): string {
  const isZod =
    tool.parameters !== null &&
    typeof tool.parameters === "object" &&
    "_zod" in tool.parameters;
  const jsonSchema = isZod
    ? z.toJSONSchema(tool.parameters as z.ZodType)
    : tool.parameters;
  return JSON.stringify({
    name: tool.name,
    description: tool.description,
    parameters: jsonSchema,
  });
}

async function buildBaseBuiltinTools(): Promise<
  Array<{
    group: string;
    name: string;
    description: string;
    parameters: unknown;
  }>
> {
  const routines = await listBuiltinRoutineTools();
  const clock = clockTools();
  const problem = reportProblemTools({
    auditStore: {} as AuditStore,
    ownerUserId: "measure-user",
    agentId: "measure-agent",
  });
  const skillRead = skillReadTools({
    store: { listSkills: async () => [] },
    actorId: "measure-agent",
  });

  const result: Array<{
    group: string;
    name: string;
    description: string;
    parameters: unknown;
  }> = [];

  for (const t of routines) {
    result.push({
      group: "builtin:routines",
      name: `routines__${t.name}`,
      description: t.description ?? "",
      parameters: t.inputSchema ?? { type: "object", properties: {} },
    });
  }
  for (const t of clock) {
    result.push({
      group: "builtin:clock",
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    });
  }
  for (const t of problem) {
    result.push({
      group: "builtin:report_problem",
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    });
  }
  for (const t of skillRead) {
    result.push({
      group: "builtin:skills_read",
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    });
  }
  return result;
}

async function measureCase(options: {
  id: string;
  title: string;
  mode: RunMode;
  memoryCount: number;
  skillCount: number;
  connectedApps: string[];
  userMessage: string;
  routineInstruction?: string;
}): Promise<CaseReport> {
  const now = new Date("2026-12-13T12:00:00.000Z");
  const timeZone = "America/Sao_Paulo";
  const baseTools = await buildBaseBuiltinTools();
  const appTools: Array<{
    group: string;
    name: string;
    description: string;
    parameters: unknown;
    granted: GrantedTool;
  }> = [];

  for (const appKey of options.connectedApps) {
    for (const tool of buildRepresentativeAppTools(appKey)) {
      appTools.push({
        group: `app:${appKey}`,
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        granted: tool,
      });
    }
  }

  const allToolEntries = [
    ...baseTools,
    ...appTools.map(({ group, name, description, parameters }) => ({
      group,
      name,
      description,
      parameters,
    })),
  ];

  // Mirror copilot.ts buildBuiltInAgent (volatileInTurn = true, #817)
  const agentName = "General Assistant";
  const agentTitle = "Personal & Operations Assistant";
  const agentRolePrompt =
    "You are a reliable operations assistant who helps the user manage email, calendar, tasks, documents, and recurring workflows accurately.";
  const standing = standingInstructionsGuidance(
    options.memoryCount > 0
      ? "Always reply in Portuguese (pt-BR). Keep summaries crisp, lead with conclusions, and cite concrete dates and figures."
      : "",
  );

  const systemSections: MeasuredBlock[] = [];
  for (const sec of promptSection(
    "identity",
    buildIdentityGuidance(agentName, agentTitle, "builtin"),
  )) {
    systemSections.push(measure("identity", sec, "stable"));
  }
  for (const sec of promptSection(
    "role",
    `${agentRolePrompt}\n\n${ROLE_SCOPE_GUIDANCE}`,
  )) {
    systemSections.push(measure("role", sec, "stable"));
  }
  for (const sec of workingGuidance({ untrusted: UNTRUSTED_GUIDANCE })) {
    const tag = parseXmlSectionName(sec, "working");
    systemSections.push(measure(`working:${tag}`, sec, "stable"));
  }
  for (const sec of configureGuidance(allToolEntries.map((t) => t.name))) {
    const tag = parseXmlSectionName(sec, "configure");
    systemSections.push(measure(`configure:${tag}`, sec, "stable"));
  }
  for (const sec of promptSection(
    "computer",
    computerGuidance({ search: false, personal: true }),
  )) {
    systemSections.push(measure("computer", sec, "stable"));
  }
  for (const sec of promptSection("person_instructions", standing, {
    asWritten: true,
  })) {
    systemSections.push(measure("person_instructions", sec, "stable"));
  }
  for (const sec of promptSection("run_mode", runModeGuidance(options.mode))) {
    systemSections.push(measure("run_mode", sec, "stable"));
  }
  for (const sec of promptSection(
    "model",
    modelGuidance("claude-sonnet-4-5-20250929"),
  )) {
    systemSections.push(measure("model", sec, "stable"));
  }
  if (options.routineInstruction) {
    const { parts } = firingChecklist([
      { id: "m1", role: "user", content: options.routineInstruction },
    ]);
    const checklist = parts.length > 0 ? checklistNotice(parts) : undefined;
    if (checklist) {
      for (const sec of promptSection("routine_checklist", checklist)) {
        systemSections.push(
          measure("routine_checklist", sec, "volatile-in-turn"),
        );
      }
    }
  }

  // Tool schemas
  const measuredTools: MeasuredTool[] = allToolEntries.map((tool) => {
    const serialized = serializeToolSchema(tool);
    return {
      name: tool.name,
      group: tool.group,
      chars: serialized.length,
      tokens: countTokens(serialized),
    };
  });

  const groupMap = new Map<
    string,
    { group: string; count: number; chars: number; tokens: number }
  >();
  for (const tool of measuredTools) {
    const existing = groupMap.get(tool.group) ?? {
      group: tool.group,
      count: 0,
      chars: 0,
      tokens: 0,
    };
    existing.count += 1;
    existing.chars += tool.chars;
    existing.tokens += tool.tokens;
    groupMap.set(tool.group, existing);
  }

  const toolsChars = measuredTools.reduce((sum, t) => sum + t.chars, 0);
  const toolsTokens = measuredTools.reduce((sum, t) => sum + t.tokens, 0);
  const topLargest = [...measuredTools]
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 10);

  // Memories (via quoteMemoryContext — real production ceilings)
  const memRecords = buildRepresentativeMemories(options.memoryCount);
  const memoryText = quoteMemoryContext(memRecords);
  const memoryTokens = memoryText ? countTokens(memoryText) : 0;

  // Skills (via skillIndexGuidance + skillHintGuidance)
  const skills = buildRepresentativeSkills(options.skillCount);
  const skillsIndexText =
    skills.length > 0 ? (skillIndexGuidance(skills) ?? "") : "";
  const skillHintsText =
    skills.length > 0
      ? (skillHintGuidance(skills, options.userMessage) ?? "")
      : "";

  // Volatile per-turn context block (#817)
  const appsGuidance = grantedToolGuidance(
    appTools.map((t) => t.granted),
    [],
    new Set<string>(),
  );
  const volatileSections: MeasuredBlock[] = [];
  const timeNote = currentTimeTurnNote(now, timeZone);
  volatileSections.push(measure("current_time", timeNote, "per-message"));
  if (appsGuidance) {
    for (const sec of promptSection("apps", appsGuidance)) {
      volatileSections.push(measure("apps", sec, "volatile-in-turn"));
    }
  }
  if (skillsIndexText) {
    for (const sec of promptSection("skills_index", skillsIndexText)) {
      volatileSections.push(measure("skills_index", sec, "volatile-in-turn"));
    }
  }
  const todayText = todayGuidance(now, timeZone);
  for (const sec of promptSection("today", todayText)) {
    volatileSections.push(measure("today", sec, "volatile-in-turn"));
  }
  if (skillHintsText) {
    for (const sec of promptSection("skill_hints", skillHintsText)) {
      volatileSections.push(measure("skill_hints", sec, "per-message"));
    }
  }
  if (memoryText) {
    volatileSections.push(
      measure("memories_context", memoryText, "per-message"),
    );
  }

  const volatileChars = volatileSections.reduce((s, b) => s + b.chars, 0);
  const volatileTokens = volatileSections.reduce((s, b) => s + b.tokens, 0);

  const convChars = options.userMessage.length;
  const convTokens = convChars > 0 ? countTokens(options.userMessage) : 0;

  const systemChars = systemSections.reduce((s, b) => s + b.chars, 0);
  const systemTokens = systemSections.reduce((s, b) => s + b.tokens, 0);

  const turnPayloadChars = volatileChars + convChars;
  const turnPayloadTokens = volatileTokens + convTokens;

  const stableSystemTokens = systemSections
    .filter((s) => s.cacheClass === "stable")
    .reduce((s, b) => s + b.tokens, 0);
  const cacheStableTokens = stableSystemTokens + toolsTokens;
  const cacheBreakingTokens =
    systemTokens - stableSystemTokens + turnPayloadTokens;

  return {
    id: options.id,
    title: options.title,
    systemSections,
    toolsSummary: {
      count: measuredTools.length,
      totalChars: toolsChars,
      totalTokens: toolsTokens,
      byGroup: [...groupMap.values()].sort((a, b) => b.tokens - a.tokens),
      topLargest,
    },
    memories: {
      inputCount: options.memoryCount,
      chars: memoryText.length,
      tokens: memoryTokens,
    },
    skills: {
      skillCount: options.skillCount,
      indexChars: skillsIndexText.length,
      indexTokens: skillsIndexText ? countTokens(skillsIndexText) : 0,
      hintsChars: skillHintsText.length,
      hintsTokens: skillHintsText ? countTokens(skillHintsText) : 0,
    },
    volatileTurnContext: {
      chars: volatileChars,
      tokens: volatileTokens,
      sections: volatileSections,
    },
    conversationMessage: {
      chars: convChars,
      tokens: convTokens,
    },
    totals: {
      systemChars,
      systemTokens,
      toolsChars,
      toolsTokens,
      turnPayloadChars,
      turnPayloadTokens,
      grandTotalChars: systemChars + toolsChars + turnPayloadChars,
      grandTotalTokens: systemTokens + toolsTokens + turnPayloadTokens,
      cacheStableTokens,
      cacheBreakingTokens,
    },
  };
}

async function main() {
  const cases: CaseReport[] = [
    await measureCase({
      id: "case-1",
      title: "Caso 1 — Agente novo, sem memórias, sem skills, conversa vazia",
      mode: "attended",
      memoryCount: 0,
      skillCount: 0,
      connectedApps: [],
      userMessage: "Olá, como você pode me ajudar hoje?",
    }),
    await measureCase({
      id: "case-2",
      title: "Caso 2 — Agente com 60 memórias, 13 skills, 5 apps conectados",
      mode: "attended",
      memoryCount: 60,
      skillCount: 13,
      connectedApps: [
        "gmail",
        "google-calendar",
        "google-drive",
        "slack",
        "linear",
      ],
      userMessage:
        "Faça meu daily brief de hoje: emails urgentes, reuniões da agenda e pendências no Linear.",
    }),
    await measureCase({
      id: "case-3",
      title:
        "Caso 3 — Disparo de rotina do mesmo agente (60 memórias, 13 skills, 5 apps)",
      mode: "routine",
      memoryCount: 60,
      skillCount: 13,
      connectedApps: [
        "gmail",
        "google-calendar",
        "google-drive",
        "slack",
        "linear",
      ],
      routineInstruction:
        "1. Check unread emails from VIP clients in Gmail.\n2. Review today's meetings in Google Calendar.\n3. List overdue high-priority Linear issues and post a concise morning briefing.",
      userMessage:
        "Scheduled routine firing:\n1. Check unread emails from VIP clients in Gmail.\n2. Review today's meetings in Google Calendar.\n3. List overdue high-priority Linear issues and post a concise morning briefing.",
    }),
  ];

  if (process.argv.includes("--json")) {
    console.log(
      JSON.stringify({ tokenizer: "js-tiktoken:cl100k_base", cases }, null, 2),
    );
    return;
  }

  console.log(
    "# Medição do Primeiro Turno (cl100k_base via server/src/knowledge/chunk.ts)\n",
  );
  for (const c of cases) {
    console.log(`## ${c.title}`);
    console.log(
      `Total: ${c.totals.grandTotalChars.toLocaleString("en-US")} chars | ${c.totals.grandTotalTokens.toLocaleString("en-US")} tokens ` +
        `(cache-stable: ${c.totals.cacheStableTokens.toLocaleString("en-US")} tok | volatile/turn: ${c.totals.cacheBreakingTokens.toLocaleString("en-US")} tok)\n`,
    );
    console.log("### System Prompt por seção (`promptSection`)");
    console.log("| Seção | Chars | Tokens | Cache |");
    console.log("| --- | ---: | ---: | --- |");
    for (const s of c.systemSections) {
      console.log(
        `| ${s.label} | ${s.chars} | ${s.tokens} | ${s.cacheClass} |`,
      );
    }
    console.log(
      `| **Subtotal System Prompt** | **${c.totals.systemChars}** | **${c.totals.systemTokens}** | — |\n`,
    );

    console.log(`### Ferramentas (${c.toolsSummary.count} tools)`);
    console.log("| Grupo | Qtd | Chars | Tokens |");
    console.log("| --- | ---: | ---: | ---: |");
    for (const g of c.toolsSummary.byGroup) {
      console.log(`| ${g.group} | ${g.count} | ${g.chars} | ${g.tokens} |`);
    }
    console.log(
      `| **Subtotal Tools** | **${c.toolsSummary.count}** | **${c.toolsSummary.totalChars}** | **${c.toolsSummary.totalTokens}** |\n`,
    );

    console.log("### Contexto de turno, Memórias, Skills e Mensagem");
    console.log("| Bloco | Chars | Tokens | Cache |");
    console.log("| --- | ---: | ---: | --- |");
    for (const v of c.volatileTurnContext.sections) {
      console.log(
        `| ${v.label} | ${v.chars} | ${v.tokens} | ${v.cacheClass} |`,
      );
    }
    console.log(
      `| user_message | ${c.conversationMessage.chars} | ${c.conversationMessage.tokens} | per-message |`,
    );
    console.log(
      `| **Subtotal Turno** | **${c.totals.turnPayloadChars}** | **${c.totals.turnPayloadTokens}** | — |\n`,
    );
  }
}

await main();
