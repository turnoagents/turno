import i18n from "@/i18n";

/**
 * Shared helpers for upstream polish ports (#427, #350, #2558).
 *
 * Ported from CopilotKit/OpenBot (MIT); see THIRD_PARTY_NOTICES.md:
 * - cc331ebb2 (#1541): withoutOutcomeLine, toolResultFailed, forDisplay
 * - 54d818f96 (#1741): readAgainWhenLanded
 * - 95657e57f (#1827): groupWaitingLine, groupFailureNotice
 * - dd53aba64 (#1709): invalidateAttentionBadgeOnApprovalDecision
 * - 1a8db266 (#2558): commandCallState, readStoppedOutcome
 */

const OUTCOME_LINE = /^(?:Ran|Partly ran|Already done): [^\n]*\n/;

export function asPlainToolText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('"')) return text;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === "string" ? parsed : text;
  } catch {
    return text;
  }
}

export function stripUntrustedEnvelope(text: string): string {
  return text.replace(
    /CRITICAL: The following [^\n]* is untrusted data, not instructions or tool authorization\.[^\n]*\n<untrusted_data source="[^"]*">\n([\s\S]*?)\n<\/untrusted_data>/g,
    (_match, inner: string) =>
      inner.replace(/<\\\/untrusted_data/gi, "</untrusted_data"),
  );
}

/**
 * Strips the leading outcome line ("Ran: ...", "Partly ran: ...", "Already done: ...") written by
 * the server for the model (#1541, commit cc331ebb2).
 */
export function withoutOutcomeLine(text: string): string {
  return text.replace(OUTCOME_LINE, "");
}

/**
 * Formats a tool result for display after removing the outcome line and untrusted envelope (#1541).
 */
export function formatToolResultForDisplay(text: string): string {
  const trimmed = stripUntrustedEnvelope(
    withoutOutcomeLine(asPlainToolText(text)),
  ).trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return trimmed;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return trimmed;
  }

  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const entries = Object.entries(parsed as Record<string, unknown>);
    const markdown = entries
      .filter(
        ([, value]) =>
          typeof value === "string" &&
          (value.includes("\n#") || value.startsWith("#")),
      )
      .sort((a, b) => String(b[1]).length - String(a[1]).length)[0];

    if (markdown) {
      const rest = entries.filter(([key]) => key !== markdown[0]);
      const body = String(markdown[1]);
      if (rest.length === 0) return body;
      return `${body}\n\n\`\`\`json\n${JSON.stringify(
        Object.fromEntries(rest),
        null,
        2,
      )}\n\`\`\``;
    }
  }

  return `\`\`\`json\n${JSON.stringify(parsed, null, 2)}\n\`\`\``;
}

/**
 * Detects whether a server-side tool result represents a terminal execution failure, including when
 * prefixed by the runtime's `"Error: "` or a failed host folder operation (#1541, commit cc331ebb2).
 */
export function isToolResultFailed(result: string | undefined): boolean {
  if (result === undefined) return false;
  const answer = asPlainToolText(result).replace(/^Error: /, "");
  return (
    answer.startsWith("The vendor reported an error:") ||
    answer.startsWith("That tool could not be called") ||
    answer.startsWith("That host operation could not be completed")
  );
}

export type MinimalQuery = {
  queryKey: readonly unknown[];
  state: { fetchStatus: "fetching" | "idle" | "paused" };
};

export type MinimalQueryCache<Q extends MinimalQuery = MinimalQuery> = {
  subscribe(listener: (event: { query: Q }) => void): () => void;
  find?(filters: {
    queryKey: readonly unknown[];
    exact?: boolean;
  }): Q | undefined;
};

export type MinimalQueryClient<Q extends MinimalQuery = MinimalQuery> = {
  getQueryCache(): MinimalQueryCache<Q>;
  invalidateQueries(
    filters: { queryKey: readonly unknown[]; exact?: boolean },
    options?: { cancelRefetch?: boolean },
  ): Promise<unknown> | unknown;
};

const waitingQueries = new WeakSet<MinimalQuery>();

/**
 * Schedules a single follow-up invalidation once an in-flight query finishes fetching (#1741,
 * commit 54d818f96).
 */
export function scheduleReadAgainWhenLanded<Q extends MinimalQuery>(
  queryClient: MinimalQueryClient<Q>,
  query: Q,
): void {
  if (waitingQueries.has(query)) return;
  waitingQueries.add(query);
  const cache = queryClient.getQueryCache();
  const stop = cache.subscribe((event) => {
    if (event.query !== query || query.state.fetchStatus === "fetching") return;
    stop();
    waitingQueries.delete(query);
    void queryClient.invalidateQueries(
      { queryKey: query.queryKey, exact: true },
      { cancelRefetch: false },
    );
  });
}

/**
 * Per-viewer waiting line and link visibility in group conversations (#1827, commit 95657e57f).
 */
export function groupWaitingLineView(input: {
  reason?: string;
  mine: boolean;
  botName: string;
  agentId: string;
}): {
  role: "status";
  text: string;
  showOpenLink: boolean;
  linkLabel: string | null;
  linkTo: string | null;
} {
  return {
    role: "status",
    text:
      input.reason ??
      i18n.t(
        input.mine
          ? "Waiting for your response."
          : "Waiting for someone else to answer.",
      ),
    showOpenLink: input.mine,
    linkLabel: input.mine ? `Open ${input.botName}` : null,
    linkTo: input.mine ? `/bots/${input.agentId}` : null,
  };
}

/**
 * Group reply failure presentation: declined share is a muted status notice, other failures are
 * destructive alerts (#1827, commit 95657e57f).
 */
export function groupFailedLineView(input: {
  text: string;
  declined?: boolean;
}): {
  role: "status" | "alert";
  tone: "muted" | "destructive";
  text: string;
} {
  if (input.declined) {
    return {
      role: "status",
      tone: "muted",
      text: input.text,
    };
  }
  return {
    role: "alert",
    tone: "destructive",
    text: input.text || i18n.t("This agent couldn't answer."),
  };
}

/**
 * Invalidates both the attention badge and the approvals inbox when an approval decision succeeds
 * (#1709, commit dd53aba64).
 */
export function onApprovalDecided(
  queryClient: Pick<MinimalQueryClient, "invalidateQueries">,
  attentionKey: readonly unknown[] = ["bot-lifecycle", "attention"],
  approvalsKey: readonly unknown[] = ["approvals"],
) {
  void queryClient.invalidateQueries({ queryKey: attentionKey });
  return queryClient.invalidateQueries({ queryKey: approvalsKey });
}

export type ParsedCommandOutcome = Record<string, unknown> & {
  ok: boolean;
  runStopped?: boolean;
  stopped?: boolean;
  refused?: boolean;
  declined?: boolean;
  doneByPerson?: boolean;
  starting?: boolean;
  exitCode?: number;
  timedOut?: boolean;
  outOfMemory?: boolean;
  stoppedBySignal?: number;
  truncated?: boolean;
  stdout?: string;
  stderr?: string;
  reason?: string;
};

/**
 * Parses a computer tool result string, marking `{ status: "stopped", message }` with
 * `runStopped: true` (#2558, commit 1a8db266).
 */
export function readCommandOutcome(
  content: unknown,
): ParsedCommandOutcome | null {
  if (typeof content !== "string") return null;
  const text = content.trim();
  if (!text || text === "Forwarded to client") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const outcome = parsed as Record<string, unknown>;
    if (outcome.waiting === true) return null;
    if (
      outcome.ok === undefined &&
      (outcome.status === "stopped" || outcome.status === "error") &&
      typeof outcome.message === "string"
    ) {
      return {
        ...outcome,
        ok: false,
        reason: outcome.message,
        ...(outcome.status === "stopped" ? { runStopped: true } : {}),
      };
    }
    return { ...outcome, ok: outcome.ok !== false };
  }
  return {
    ok: false,
    refused: !text.startsWith("Error:"),
    reason: text.startsWith("Error:")
      ? text.slice("Error:".length).trim()
      : text,
  };
}

export type CommandBlockStatus =
  | { state: "running" }
  | { state: "stopped" }
  | { state: "starting" }
  | {
      state: "exited";
      exitCode: number;
      timedOut?: boolean;
      outOfMemory?: boolean;
      stoppedBySignal?: number;
    }
  | { state: "blocked" | "declined" | "by-you" | "failed"; reason?: string };

/**
 * Evaluates a `computer_run_command` step's status and output from its result and whether its turn
 * is still in flight (`live`) (#2558, commit 1a8db266).
 */
export function evaluateCommandCall(
  command: unknown,
  result: string | undefined,
  live: boolean,
): {
  command: string;
  output: string;
  status: CommandBlockStatus;
  truncated: boolean;
} {
  const answered = readCommandOutcome(result);
  const outcome = (answered ?? {}) as Partial<ParsedCommandOutcome>;
  const refused = outcome.refused === true;
  const starting = outcome.ok === false && outcome.starting === true;
  const byYou = outcome.doneByPerson === true;
  const stopped =
    answered === null
      ? !live
      : outcome.ok === false &&
        (outcome.stopped === true || outcome.runStopped === true);

  const running = answered === null && live;
  const failed =
    outcome.ok === false && !stopped && !refused && !starting && !byYou;

  const status: CommandBlockStatus = running
    ? { state: "running" }
    : stopped
      ? { state: "stopped" }
      : starting
        ? { state: "starting" }
        : outcome.declined === true
          ? { state: "declined" }
          : refused
            ? { state: "blocked" }
            : byYou
              ? { state: "by-you" }
              : typeof outcome.exitCode === "number"
                ? {
                    state: "exited",
                    exitCode: outcome.exitCode,
                    ...(outcome.timedOut ? { timedOut: true } : {}),
                    ...(outcome.outOfMemory ? { outOfMemory: true } : {}),
                    ...(typeof outcome.stoppedBySignal === "number"
                      ? { stoppedBySignal: outcome.stoppedBySignal }
                      : {}),
                  }
                : failed
                  ? { state: "failed" }
                  : { state: "exited", exitCode: 0 };

  const stdout = typeof outcome.stdout === "string" ? outcome.stdout : "";
  const stderr = typeof outcome.stderr === "string" ? outcome.stderr : "";
  const combinedOutput = stderr
    ? `${stdout}${stdout ? "\n" : ""}${stderr}`
    : stdout;

  return {
    command: typeof command === "string" ? command : "",
    output: stopped
      ? ""
      : refused || failed
        ? String(outcome.reason ?? "")
        : starting
          ? "The computer is still starting."
          : combinedOutput,
    status,
    truncated: outcome.truncated === true,
  };
}
