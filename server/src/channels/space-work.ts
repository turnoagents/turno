import type { BaseEvent } from "@ag-ui/client";

const MAX_WORK_STEPS = 80;
const MAX_STEP_TITLE_CHARS = 120;

export const HANDOFF_BRIEF_LIMITS = {
  goal: 500,
  context: 1_200,
  doneWhen: 500,
  maxFiles: 20,
  maxFilePathChars: 260,
} as const;

export type SpaceWorkStep = {
  title: string;
  /** The tool the step called, by its identifier, so the app can name it in the person's language. */
  tool?: string;
  at: string;
};

export type StoredSpaceWork = {
  startedAt: string;
  answeredAt?: string | null;
  durationMs?: number | null;
  activity?: string | null;
  steps: SpaceWorkStep[];
};

export type SpaceWorkSummary = {
  steps: number;
  durationMs: number;
};

export type SpaceWorkingItem = {
  agentId: string;
  messageId: string;
  activity: string | null;
  steps: number;
  startedAt: string;
};

export type SpaceWorkPanel = {
  messageId: string;
  agentId: string;
  status: "queued" | "running" | "waiting" | "completed" | "failed";
  steps: SpaceWorkStep[];
  answeredAt: string | null;
  durationMs: number | null;
  threadLink: string | null;
  canOpenThread: boolean;
};

export type SpaceHandoffBrief = {
  to: string;
  goal: string;
  context: string;
  files: string[];
  doneWhen: string;
};

export type SpacePendingApproval = {
  approvalId: string;
  messageId: string;
  agentId: string;
  ownerUserId: string;
  ownerName: string;
  summary: string;
  canDecide: boolean;
};

function clampSingleLine(value: string, maxChars: number): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function humanizeToolName(raw: string): string {
  const tail = raw.includes("/") ? (raw.split("/").pop() ?? raw) : raw;
  const spaced = tail
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  if (!spaced) return UNNAMED_STEP;
  const titled = spaced.charAt(0).toUpperCase() + spaced.slice(1);
  return clampSingleLine(titled, MAX_STEP_TITLE_CHARS);
}

/** What a stored step says when its own words came from the model and may carry the conversation. */
const UNNAMED_STEP = "Working on a step";

/** An identifier the server offered, never a sentence: the only step words kept at rest. */
const TOOL_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,95}$/;

function storedStep(step: SpaceWorkStep): SpaceWorkStep {
  return step.tool
    ? { title: humanizeToolName(step.tool), tool: step.tool, at: step.at }
    : { title: UNNAMED_STEP, at: step.at };
}

/**
 * Extracts ONLY a short, safe step title from an AG-UI run event.
 * Never reads or returns prompt text, deltas, summaries, tool arguments, or tool outputs.
 */
function workStepFromEvent(
  event: BaseEvent | undefined,
): { title: string; tool?: string; recordStep: boolean } | null {
  if (!event || typeof event !== "object") return null;
  const candidate = event as Record<string, unknown>;
  const type = typeof candidate.type === "string" ? candidate.type : "";

  if (type === "STEP_STARTED" && typeof candidate.stepName === "string") {
    const title = clampSingleLine(candidate.stepName, MAX_STEP_TITLE_CHARS);
    return title ? { title, recordStep: true } : null;
  }

  if (
    type === "TOOL_CALL_START" &&
    typeof candidate.toolCallName === "string"
  ) {
    const tool = candidate.toolCallName.trim();
    if (!TOOL_IDENTIFIER.test(tool))
      return { title: UNNAMED_STEP, recordStep: true };
    return { title: humanizeToolName(tool), tool, recordStep: true };
  }

  if (type === "CUSTOM" && candidate.name === "openbot.tool.pending") {
    const value =
      candidate.value && typeof candidate.value === "object"
        ? (candidate.value as Record<string, unknown>)
        : null;
    const rawLabel =
      typeof value?.label === "string"
        ? value.label
        : typeof value?.toolName === "string"
          ? humanizeToolName(value.toolName)
          : null;
    if (!rawLabel) return null;
    const title = clampSingleLine(rawLabel, MAX_STEP_TITLE_CHARS);
    return title ? { title, recordStep: false } : null;
  }

  return null;
}

export function createWorkTracker(startedAt = new Date()) {
  const startedIso = startedAt.toISOString();
  const startedMs = startedAt.getTime();
  const steps: SpaceWorkStep[] = [];
  let activity: string | null = null;
  let dirty = false;

  return {
    observe(event: BaseEvent | undefined, now = new Date()): boolean {
      const parsed = workStepFromEvent(event);
      if (!parsed) return false;
      activity = parsed.title;
      if (parsed.recordStep && steps.length < MAX_WORK_STEPS) {
        const prev = steps.at(-1);
        if (!prev || prev.title !== parsed.title) {
          steps.push({
            title: parsed.title,
            ...(parsed.tool ? { tool: parsed.tool } : {}),
            at: now.toISOString(),
          });
        }
      }
      dirty = true;
      return true;
    },
    consumeDirty(): boolean {
      const was = dirty;
      dirty = false;
      return was;
    },
    snapshot(now = new Date()): StoredSpaceWork {
      return {
        startedAt: startedIso,
        durationMs: Math.max(0, now.getTime() - startedMs),
        activity,
        // Tools keep their name; a step's own sentence does not outlive the live activity.
        steps: steps.map(storedStep),
      };
    },
    finish(
      status: "completed" | "waiting" | "failed",
      finishedAt = new Date(),
    ): StoredSpaceWork {
      const answeredAt =
        status === "completed" ? finishedAt.toISOString() : null;
      return {
        startedAt: startedIso,
        answeredAt,
        durationMs: Math.max(0, finishedAt.getTime() - startedMs),
        activity: null,
        // Never store raw step titles in finished details.work.steps.
        steps: steps.map(storedStep),
      };
    },
  };
}

export function readStoredWork(
  details: Record<string, unknown> | null | undefined,
): StoredSpaceWork | null {
  if (!details || typeof details !== "object") return null;
  const raw = details.work;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const startedAt =
    typeof record.startedAt === "string" ? record.startedAt : null;
  if (!startedAt) return null;
  const rawSteps = Array.isArray(record.steps) ? record.steps : [];
  const steps: SpaceWorkStep[] = [];
  for (const item of rawSteps) {
    if (!item || typeof item !== "object") continue;
    const step = item as Record<string, unknown>;
    if (typeof step.title === "string" && typeof step.at === "string") {
      steps.push({
        title: clampSingleLine(step.title, MAX_STEP_TITLE_CHARS),
        ...(typeof step.tool === "string" && TOOL_IDENTIFIER.test(step.tool)
          ? { tool: step.tool }
          : {}),
        at: step.at,
      });
    }
    if (steps.length >= MAX_WORK_STEPS) break;
  }
  return {
    startedAt,
    answeredAt:
      typeof record.answeredAt === "string" ? record.answeredAt : null,
    durationMs:
      typeof record.durationMs === "number" &&
      Number.isFinite(record.durationMs) &&
      record.durationMs >= 0
        ? Math.round(record.durationMs)
        : null,
    activity:
      typeof record.activity === "string" && record.activity.trim()
        ? clampSingleLine(record.activity, MAX_STEP_TITLE_CHARS)
        : null,
    steps,
  };
}

export function workSummaryFrom(
  details: Record<string, unknown> | null | undefined,
  status: string,
  createdAt: Date | string,
  nowMs = Date.now(),
): SpaceWorkSummary | null {
  const work = readStoredWork(details);
  if (!work) return null;
  if (work.durationMs !== null && work.durationMs !== undefined) {
    return { steps: work.steps.length, durationMs: work.durationMs };
  }
  if (status === "running") {
    const startMs = Date.parse(work.startedAt) || Date.parse(String(createdAt));
    return {
      steps: work.steps.length,
      durationMs: Number.isFinite(startMs) ? Math.max(0, nowMs - startMs) : 0,
    };
  }
  return { steps: work.steps.length, durationMs: 0 };
}

/** Read-only URL that opens this Bot's group thread for its owner. */
export function spaceThreadLink(
  agentId: string,
  threadId: string | null | undefined,
): string | null {
  if (!threadId) return null;
  return `/bot?agent=${encodeURIComponent(agentId)}&thread=${encodeURIComponent(threadId)}&readonly=1`;
}

function decodeForPathCheck(value: string): string | null {
  let current = value;
  for (let i = 0; i < 3; i++) {
    if (!current.includes("%")) break;
    try {
      const next = decodeURIComponent(current);
      if (next === current) break;
      current = next;
    } catch {
      return null;
    }
  }
  return current.normalize("NFKC");
}

/**
 * Sanitizes a file reference for a handoff brief.
 * Accepts ONLY relative file paths / references — never inline file contents, schemes,
 * drive-prefixed paths, encoded traversal, or multi-line blobs.
 */
export function sanitizeFileRef(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // Reject multi-line strings, null bytes, or code fences (sign of inline content, not a path)
  if (/[\r\n\0]/.test(raw) || raw.includes("```")) return null;
  const trimmed = raw
    .trim()
    .replace(/^[-*•]\s*/, "")
    .replace(/^`([^`]+)`$/, "$1")
    .trim();
  if (!trimmed || trimmed.length > HANDOFF_BRIEF_LIMITS.maxFilePathChars) {
    return null;
  }
  // Reject remaining backticks, inline code syntax, or obvious prose paragraphs (> 6 spaces)
  if (
    trimmed.includes("`") ||
    /[;{}'"]/.test(trimmed) ||
    (trimmed.match(/\s/g)?.length ?? 0) > 6
  ) {
    return null;
  }
  const decoded = decodeForPathCheck(trimmed);
  if (!decoded || /[\r\n\0]/.test(decoded)) return null;
  // Reject URI schemes (file://, https://, etc.), Windows drive letters (C:...), backslashes,
  // PEM/key headers, path traversal (raw or decoded), absolute/home paths, and raw base64 blobs
  for (const candidate of [trimmed, decoded]) {
    if (
      candidate.includes("://") ||
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate) ||
      candidate.includes("\\") ||
      /^-{3,}/.test(candidate) ||
      /-{3,}$/.test(candidate) ||
      /\b(?:BEGIN|END)\s+[A-Z0-9 ]*KEY\b/i.test(candidate) ||
      /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(candidate) ||
      /^(?:[\\/~]|[a-zA-Z]:)/.test(candidate) ||
      (/^[A-Za-z0-9+/=]{40,}$/.test(candidate) && !candidate.includes("."))
    ) {
      return null;
    }
  }
  return trimmed;
}

function clampField(value: unknown, maxChars: number): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function sanitizeHandoffBrief(
  input: Partial<SpaceHandoffBrief> & { to: string },
): SpaceHandoffBrief | null {
  const to = typeof input.to === "string" ? input.to.trim() : "";
  if (!to) return null;
  const goal = clampField(input.goal, HANDOFF_BRIEF_LIMITS.goal);
  const context = clampField(input.context, HANDOFF_BRIEF_LIMITS.context);
  const doneWhen = clampField(input.doneWhen, HANDOFF_BRIEF_LIMITS.doneWhen);
  const rawFiles = Array.isArray(input.files) ? input.files : [];
  const files: string[] = [];
  const seen = new Set<string>();
  for (const entry of rawFiles) {
    const clean = sanitizeFileRef(entry);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    files.push(clean);
    if (files.length >= HANDOFF_BRIEF_LIMITS.maxFiles) break;
  }
  if (!goal && !context && !doneWhen && files.length === 0) return null;
  return { to, goal, context, files, doneWhen };
}

export function readHandoffBrief(
  details: Record<string, unknown> | null | undefined,
): SpaceHandoffBrief | null {
  if (!details || typeof details !== "object") return null;
  const raw = details.handoffBrief;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.to !== "string") return null;
  return sanitizeHandoffBrief({
    to: rec.to,
    goal: typeof rec.goal === "string" ? rec.goal : "",
    context: typeof rec.context === "string" ? rec.context : "",
    files: Array.isArray(rec.files)
      ? rec.files.filter((f): f is string => typeof f === "string")
      : [],
    doneWhen: typeof rec.doneWhen === "string" ? rec.doneWhen : "",
  });
}

const BRIEF_HEADER_PATTERN =
  /^\s*(?:[-*•]\s*)?(?:\*{1,2})?(objetivo|goal|contexto|context|arquivos|files|pronto\s+quando|done\s+when)(?:\*{1,2})?\s*:\s*(.*)$/i;

/**
 * Extracts a structured handoff brief (Goal / Context / Files / Done when) from a Bot's Space
 * reply when it addresses a peer with `@Name`. Returns null when the reply has no structured brief.
 */
export function extractHandoffBrief(
  reply: string,
  targetAgentId: string,
): SpaceHandoffBrief | null {
  const lines = reply.split(/\r?\n/);
  const buckets: {
    goal: string[];
    context: string[];
    files: string[];
    doneWhen: string[];
  } = {
    goal: [],
    context: [],
    files: [],
    doneWhen: [],
  };
  let active: keyof typeof buckets | null = null;
  let matchedHeaders = 0;

  for (const line of lines) {
    const match = BRIEF_HEADER_PATTERN.exec(line);
    if (match) {
      const label = (match[1] ?? "").toLowerCase().replace(/\s+/g, " ");
      const rest = (match[2] ?? "").trim();
      matchedHeaders += 1;
      if (label === "objetivo" || label === "goal") active = "goal";
      else if (label === "contexto" || label === "context") active = "context";
      else if (label === "arquivos" || label === "files") active = "files";
      else active = "doneWhen";
      if (rest) {
        if (active === "files") {
          for (const part of rest.split(",")) {
            if (part.trim()) buckets.files.push(part.trim());
          }
        } else {
          buckets[active].push(rest);
        }
      }
      continue;
    }
    if (!active) continue;
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (active === "files") {
      buckets.files.push(trimmed);
    } else {
      buckets[active].push(trimmed);
    }
  }

  if (matchedHeaders === 0) return null;
  return sanitizeHandoffBrief({
    to: targetAgentId,
    goal: buckets.goal.join(" "),
    context: buckets.context.join(" "),
    files: buckets.files,
    doneWhen: buckets.doneWhen.join(" "),
  });
}

/**
 * Formats a structured handoff brief as the compact instruction handed to the receiving Bot
 * (paired with the #743 delta + summary).
 */
export function formatHandoffBriefInstruction(
  fromName: string,
  brief: SpaceHandoffBrief,
): string {
  const lines: string[] = [
    `${fromName} handed off a task to you in this Space with the following brief:`,
  ];
  if (brief.goal) lines.push(`Goal: ${brief.goal}`);
  if (brief.context) lines.push(`Context: ${brief.context}`);
  if (brief.files.length > 0) lines.push(`Files: ${brief.files.join(", ")}`);
  if (brief.doneWhen) lines.push(`Done when: ${brief.doneWhen}`);
  return lines.join("\n");
}
