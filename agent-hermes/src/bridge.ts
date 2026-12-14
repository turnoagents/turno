/*
 * Limits, request refusals and structured logging adapted from the Hermes bridge in
 * arcadegeek23/OpenBot, branch fix/issue-219-openbot-hermes (MIT).
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { a2uiActionText } from "./a2ui";
import { HermesEventMapper } from "./agui";
import type { BridgeConfig } from "./config";
import type { HermesFileDelivery } from "./file-delivery";
import type { HermesPort } from "./hermes-client";
import { HermesError } from "./hermes-client";
import { profileNameFor } from "./profile-name";
import { redact, redactedPreview } from "./redact";
import type {
  HermesRunRegistry,
  HermesRunStatus,
  LeaseAttempt,
} from "./run-registry";
import { sharedFileRoots } from "./share-roots";
import type { AguiEvent, AguiResumeEntry, AguiRunInput } from "./types";
import { asNumber, asRecord, asString, lastUserText } from "./types";

type PendingApproval = {
  threadId: string;
  hermesRunId: string;
  interruptId: string;
  promptId: string;
  executionGeneration?: number;
  lastSeq: number;
  sessionId: string;
  createdAt: number;
  choices: string[];
  command: string;
  description: string;
  /** The signed assertion of the run that parked here, so a resume keeps its MCP context. */
  runToken?: string;
};

export type BridgeDeps = {
  hermes: HermesPort;
  /**
   * The Hermes client for one profile, when the gateway serves profiles at `/p/<profile>`. Without it,
   * every run goes to `hermes`, as before.
   */
  hermesFor?: (profile: string) => HermesPort;
  /** The bridge's MCP proxy, when Hermes is configured to use Platform tools. */
  mcp?: (request: Request) => Promise<Response>;
  /** The server's durable run journal, when the deployment has one. */
  runs?: HermesRunRegistry;
  /** Where a file this run produced is handed over (`F1`). Absent leaves `MEDIA:` markers inert. */
  files?: HermesFileDelivery;
  /** Deployment admission guard. It must hold its fence until start/resume is handed to Hermes. */
  admission?: { withAdmission<T>(work: () => Promise<T>): Promise<T> };
  now?: () => number;
  log?: (line: Record<string, unknown>) => void;
  /** How long a run waits for the Bot's profile lease before it answers `agent_busy`. */
  leaseWaitMs?: number;
  /** How often a live run renews its lease. The server expires a lease after ten minutes. */
  leaseRenewMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

const LEASE_WAIT_MS = 120_000;
const LEASE_RENEW_MS = 60_000;
const LEASE_POLL_MS = 500;

/** A live claim on the Bot's lease, held by one conversation's run until the run is over. */
type ProfileHold = {
  /** Records whether the run is parked on an approval, at once. */
  setWaiting(waiting: boolean): void;
  stop(): void;
};

/** The id of the newest user message, which the lease records as the run's message. */
function lastUserMessageId(messages: unknown): string | undefined {
  if (!Array.isArray(messages)) return undefined;
  const message = [...messages]
    .reverse()
    .map((candidate) => asRecord(candidate))
    .find((candidate) => candidate?.role === "user");
  const id = asString(message?.id);
  return id && id.length <= 200 ? id : undefined;
}

const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  connection: "keep-alive",
  "x-accel-buffering": "no",
};

function json(
  status: number,
  body: Record<string, unknown>,
  headers?: HeadersInit,
) {
  return Response.json(body, { status, headers });
}

function hashed(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function sameSecret(left: string, right: string): boolean {
  return timingSafeEqual(hashed(left), hashed(right));
}

function choiceFrom(payload: unknown): string | undefined {
  if (typeof payload === "string") return payload;
  const record = asRecord(payload);
  if (!record) return undefined;
  const named = asString(record.choice);
  if (named) return named;
  if (record.approved === true) return "once";
  if (record.approved === false) return "deny";
  return undefined;
}

/**
 * The AG-UI endpoint OpenBot registers as a managed agent.
 *
 * The bridge owns no conversation state beyond a run in flight and an approval waiting for an
 * answer: Hermes keeps the session, keyed by the OpenBot thread id, so a restart of this process
 * loses nothing a person can see. What it does keep is the interrupt id and the last event
 * sequence, because the resume request has to name the former and skip the events the first request
 * already delivered.
 */
export class HermesBridge {
  readonly #config: BridgeConfig;
  /** Where a produced file is handed over. Absent: markers are stripped and nothing is delivered. */
  readonly #files: HermesFileDelivery | undefined;
  readonly #hermes: HermesPort;
  readonly #hermesFor: (profile: string | undefined) => HermesPort;
  /** The profile each Hermes run was started in, so its events, approval and stop reach the same profile. */
  readonly #profileOfRun = new Map<string, string>();
  readonly #now: () => number;
  readonly #log: (line: Record<string, unknown>) => void;
  readonly #pending = new Map<string, PendingApproval>();
  /** The Bot's lease per conversation, held from admission until the run is over (see #settleHold). */
  readonly #holds = new Map<string, ProfileHold>();
  readonly #activeThreads = new Set<string>();
  /** The signed run assertion per live conversation, for the MCP proxy. Never logged or sent. */
  readonly #runTokens = new Map<string, string>();
  /** The one live stream, where an intercepted `render_ui` call is drawn. */
  readonly #live = new Map<
    string,
    {
      runId: string;
      send: (event: AguiEvent) => void;
      calls: number;
    }
  >();
  readonly #mcp: ((request: Request) => Promise<Response>) | undefined;
  readonly #runs: HermesRunRegistry | undefined;
  readonly #admission: BridgeDeps["admission"];
  readonly #leaseWaitMs: number;
  readonly #leaseRenewMs: number;
  readonly #sleep: (ms: number) => Promise<void>;
  #active = 0;

  constructor(config: BridgeConfig, deps: BridgeDeps) {
    this.#config = config;
    this.#hermes = deps.hermes;
    this.#hermesFor = (profile) =>
      profile && deps.hermesFor ? deps.hermesFor(profile) : deps.hermes;
    this.#mcp = deps.mcp;
    this.#runs = deps.runs;
    this.#files = deps.files;
    this.#admission = deps.admission;
    this.#leaseWaitMs = deps.leaseWaitMs ?? LEASE_WAIT_MS;
    this.#leaseRenewMs = deps.leaseRenewMs ?? LEASE_RENEW_MS;
    this.#sleep =
      deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#now = deps.now ?? Date.now;
    this.#log =
      deps.log ??
      ((line) => {
        console.info(JSON.stringify(line));
      });
  }

  /** The approval, if any, this conversation is waiting on. Exposed for the sweep test. */
  pending(threadId: string): PendingApproval | undefined {
    return this.#pending.get(threadId);
  }

  /**
   * What the MCP proxy may attach to a `tools/call`: the one live run's signed assertion, or an
   * explicit count when there is none or more than one. The assertion never leaves this process
   * except to the Platform over the bridge's own authenticated call.
   */
  mcpContext(): { token?: string; active: number } {
    // Count every live run, not only the ones that carried an assertion: a tokenless run beside a
    // token-bearing one is still an ambiguous call, and attributing it to the token would be wrong.
    const active = this.#active;
    if (active !== 1 || this.#runTokens.size !== 1) return { active };
    return { active, token: [...this.#runTokens.values()][0] as string };
  }

  /**
   * Draw a `render_ui` call the MCP proxy saw and the Platform accepted.
   *
   * Hermes' public event stream carries a tool call's name and a bounded preview, not its
   * arguments, so the preview is not enough to draw the interface. The proxy has the full
   * arguments; this puts them into the AG-UI stream as a normal tool call, and the runtime's
   * generative UI middleware validates and draws them. The mapper is told to drop the
   * `tool.started`/`tool.completed` pair that follows, which would otherwise replace this call by
   * a preview.
   *
   * One live run at a time, the same rule the MCP context uses: with two, the call cannot be
   * attributed and nothing is drawn.
   */
  renderUi(args: Record<string, unknown>): boolean {
    if (this.#live.size !== 1) return false;
    const live = [...this.#live.values()][0];
    if (!live) return false;
    const toolCallId = `render_ui_${live.runId}_${++live.calls}`;
    live.send({
      type: "TOOL_CALL_START",
      toolCallId,
      toolCallName: "render_ui",
      parentMessageId: `msg_${live.runId}_tools`,
    });
    live.send({
      type: "TOOL_CALL_ARGS",
      toolCallId,
      delta: JSON.stringify(args),
    });
    live.send({ type: "TOOL_CALL_END", toolCallId });
    return true;
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET")
      return json(200, { status: "ok" });
    if (this.#config.mcpPath && url.pathname === this.#config.mcpPath) {
      if (!this.#mcp) return json(404, { error: "Not found." });
      return this.#mcp(request);
    }
    if (!this.#authorized(request))
      return json(
        401,
        { error: "Unauthorized." },
        { "www-authenticate": "Bearer" },
      );
    if (url.pathname === "/v1/capabilities" && request.method === "GET") {
      try {
        return json(200, await this.#hermes.capabilities());
      } catch (error) {
        return this.#upstreamFailure(error);
      }
    }
    if (url.pathname === "/ag-ui" && request.method === "POST")
      return this.#run(request);
    return json(404, { error: "Not found." });
  }

  /** Stop approvals nobody answered before their deadline. */
  async sweep(now = this.#now()): Promise<void> {
    for (const [threadId, pending] of this.#pending) {
      if (now - pending.createdAt < this.#config.pendingTtlMs) continue;
      this.#pending.delete(threadId);
      this.#settleHold(threadId);
      this.#log({
        type: "bridge.approval.expired",
        approvalId: pending.interruptId,
        threadId,
      });
      await this.#stop(pending.hermesRunId);
    }
  }

  #authorized(request: Request): boolean {
    const bearer = request.headers.get("authorization") ?? "";
    const value = bearer.startsWith("Bearer ") ? bearer.slice(7).trim() : "";
    const managed = request.headers.get("x-openbot-agent-token")?.trim() ?? "";
    return (
      (value.length > 0 && sameSecret(value, this.#config.agentToken)) ||
      (managed.length > 0 && sameSecret(managed, this.#config.agentToken))
    );
  }

  async #run(request: Request): Promise<Response> {
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > this.#config.maxBodyBytes)
      return json(413, {
        error: "The request is too large.",
        code: "body_too_large",
      });
    let raw: string;
    try {
      raw = await request.text();
    } catch {
      return json(400, { error: "The request could not be read." });
    }
    if (raw.length > this.#config.maxBodyBytes)
      return json(413, {
        error: "The request is too large.",
        code: "body_too_large",
      });
    let input: AguiRunInput;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error("not an object");
      input = parsed as AguiRunInput;
    } catch {
      return json(400, { error: "Supply a valid AG-UI run." });
    }
    const threadId = asString(input.threadId);
    const runId = asString(input.runId);
    if (!threadId || !runId)
      return json(400, {
        error: "The run needs a threadId and a runId.",
      });
    if (input.messages !== undefined && !Array.isArray(input.messages))
      return json(400, { error: "messages must be a list." });
    const resume = Array.isArray(input.resume)
      ? (input.resume as AguiResumeEntry[])
      : [];
    const execute = () =>
      resume.length > 0
        ? this.#resume(request, { threadId, runId }, resume)
        : this.#start(request, { threadId, runId }, input);
    if (!this.#admission) return execute();
    try {
      return await this.#admission.withAdmission(execute);
    } catch {
      return json(503, {
        error: "The model account is being disconnected or is unavailable.",
        code: "model_account_unavailable",
      });
    }
  }

  async #start(
    request: Request,
    run: { threadId: string; runId: string },
    input: AguiRunInput,
  ): Promise<Response> {
    if (this.#pending.has(run.threadId))
      return json(409, {
        error:
          "This conversation is waiting for an approval. Answer it before sending another message.",
        code: "approval_pending",
      });
    const forwarded = asRecord(input.forwardedProps);
    const runToken = forwarded ? asString(forwarded.openbotRun) : undefined;
    // The server sets `openbotBotId` on every run after the caller's own props, so it names the Bot.
    const botId = forwarded ? asString(forwarded.openbotBotId) : undefined;
    const hermesProfile = botId ? profileNameFor(botId) : undefined;
    /*
     * A form submission is the person's message for this turn: the browser sets the structured
     * action on the run, and the bridge turns it into text. It is validated and sanitized again
     * here, because the bridge is a managed endpoint of its own; a malformed or oversized action is
     * refused before Hermes sees it.
     */
    const action = forwarded ? asRecord(forwarded.a2uiAction) : undefined;
    const actionText = action ? a2uiActionText(action) : undefined;
    if (action && !actionText)
      return json(413, {
        error:
          "The form submission could not be read or is larger than this bridge accepts.",
        code: "form_action_invalid",
      });
    const text = (actionText ?? lastUserText(input.messages)).trim();
    if (!text)
      return json(400, {
        error: "A message is required.",
        code: "message_required",
      });
    if (text.length > this.#config.maxInputChars)
      return json(413, {
        error: "The message is longer than this bridge accepts.",
        code: "input_too_large",
      });
    const threadRelease = this.#acquire(run.threadId);
    if (!threadRelease) return this.#busy(run.threadId);
    // The Bot's profile lease comes before any Hermes run and is held until this stream ends.
    const profile = await this.#holdProfile(
      runToken,
      lastUserMessageId(input.messages),
    );
    if (!profile.ok) {
      threadRelease();
      return profile.response;
    }
    if (profile.hold) this.#holds.set(run.threadId, profile.hold);
    const release = () => {
      this.#settleHold(run.threadId);
      threadRelease();
    };

    /*
     * A retry of the same OpenBot run must not create a second Hermes run. If the journal still has
     * it running or waiting, reconnect to that Hermes run from its last sequence. A run the journal
     * already completed or lost is not re-executed: the caller starts a new run id instead.
     */
    const existing =
      this.#runs && runToken
        ? await this.#runs.get(run.runId).catch(() => null)
        : null;
    if (
      existing?.status === "completed" ||
      existing?.status === "cancelled" ||
      existing?.status === "lost"
    ) {
      release();
      return json(409, {
        error: "This run already ended. Start a new run.",
        code: "run_finished",
      });
    }

    let hermesRunId: string;
    let fromSeq = -1;
    if (
      existing?.hermesRunId &&
      (existing.status === "running" || existing.status === "waiting")
    ) {
      hermesRunId = existing.hermesRunId;
      fromSeq = existing.lastSeq;
    } else {
      try {
        const created = await this.#hermesFor(hermesProfile).createRun(
          text,
          run.threadId,
          undefined,
          { idempotencyKey: run.runId },
        );
        hermesRunId = created.runId;
        if (hermesProfile) this.#profileOfRun.set(hermesRunId, hermesProfile);
      } catch (error) {
        release();
        return this.#upstreamFailure(error);
      }
    }
    this.#record(runToken, "running", {
      hermesRunId,
      sessionId: run.threadId,
      lastSeq: fromSeq,
    });
    this.#log({
      type: "bridge.run.started",
      threadId: run.threadId,
      runId: run.runId,
      hermesRunId,
    });
    const mapper = new HermesEventMapper(
      run,
      this.#config.maxOutputChars,
      (value) => redact(value, [this.#config.hermesApiKey]),
      // The proxy draws a render_ui call with its full arguments; Hermes' preview pair would
      // replace it and add a second result.
      this.#mcp ? ["render_ui"] : [],
    );
    return this.#stream(request, {
      run,
      hermesRunId,
      fromSeq,
      mapper,
      release,
      announceStart: true,
      ...(runToken ? { runToken } : {}),
      ...(hermesProfile ? { profile: hermesProfile } : {}),
      ...(botId ? { botId } : {}),
    });
  }

  async #resume(
    request: Request,
    run: { threadId: string; runId: string },
    entries: AguiResumeEntry[],
  ): Promise<Response> {
    const pending = this.#pending.get(run.threadId);
    if (!pending)
      return json(409, {
        error: "This conversation is not waiting for an approval.",
        code: "no_pending_approval",
      });
    const entry = entries.find(
      (candidate) => candidate.interruptId === pending.interruptId,
    );
    if (!entry)
      return json(409, {
        error: "That approval is not the one this conversation is waiting for.",
        code: "unknown_interrupt",
      });
    const status = asString(entry.status);
    if (status !== "resolved" && status !== "cancelled")
      return json(400, {
        error: "An approval answer must be resolved or cancelled.",
        code: "invalid_resume_status",
      });
    const threadRelease = this.#acquire(run.threadId);
    if (!threadRelease) return this.#busy(run.threadId);
    // The answer resumes the run that holds the Bot's lease: the lease goes on with it.
    this.#holds.get(run.threadId)?.setWaiting(false);
    const release = () => {
      this.#settleHold(run.threadId);
      threadRelease();
    };

    if (status === "cancelled") {
      this.#pending.delete(run.threadId);
      await this.#stop(pending.hermesRunId);
      release();
      this.#log({
        type: "bridge.approval.cancelled",
        approvalId: pending.interruptId,
        threadId: run.threadId,
      });
      return this.#oneShot(run, [
        {
          type: "CUSTOM",
          name: "hermes.approval.resolved",
          value: { id: pending.interruptId, choice: "cancelled" },
        },
        {
          type: "RUN_FINISHED",
          threadId: run.threadId,
          runId: run.runId,
          outcome: { type: "cancelled" },
        },
      ]);
    }
    const choice = choiceFrom(entry.payload);
    if (!choice || !pending.choices.includes(choice)) {
      release();
      return json(400, {
        error: `Choose one of: ${pending.choices.join(", ")}.`,
        code: "invalid_approval_choice",
      });
    }
    try {
      await this.#hermesFor(
        this.#profileOfRun.get(pending.hermesRunId),
      ).resolveApproval(pending.hermesRunId, {
        choice,
        requestId: pending.promptId,
        ...(pending.executionGeneration === undefined
          ? {}
          : { executionGeneration: pending.executionGeneration }),
      });
    } catch (error) {
      // Keep the pending state: the approval did not reach Hermes, so the person can answer again.
      release();
      return this.#upstreamFailure(error);
    }
    this.#pending.delete(run.threadId);
    this.#log({
      type: "bridge.approval.resolved",
      approvalId: pending.interruptId,
      threadId: run.threadId,
      choice,
    });
    const mapper = new HermesEventMapper(
      run,
      this.#config.maxOutputChars,
      (value) => redact(value, [this.#config.hermesApiKey]),
      // The proxy draws a render_ui call with its full arguments; Hermes' preview pair would
      // replace it and add a second result.
      this.#mcp ? ["render_ui"] : [],
    );
    return this.#stream(request, {
      run,
      hermesRunId: pending.hermesRunId,
      fromSeq: pending.lastSeq,
      mapper,
      release,
      announceStart: false,
      decision: { id: pending.interruptId, choice },
      ...(pending.runToken ? { runToken: pending.runToken } : {}),
    });
  }

  /**
   * Best effort: the stream never waits on the run journal, and a journal that is down never turns a
   * working run into a failed one. The row is what reconciliation reads after a death.
   */
  /**
   * Hand over every file this run's answer named with a `MEDIA:` marker (`F1`).
   *
   * WHERE THE TRUST BOUNDARY ACTUALLY IS. The marker arrives in the model's own answer text, not in
   * a tool's output, so the producer allowlist Hermes keeps (`mayDeliverMedia`) does not apply to
   * this path: a model that echoes a path is indistinguishable from one that produced it. What makes
   * that safe is the SERVER's rule, not a name check here — `readSharedFile` resolves the real path
   * and refuses anything outside the deployment's allowed folders, so an echoed `/etc/passwd` is a
   * refusal, and what remains reachable is the Hermes home this deployment already owns.
   *
   * `mayDeliverMedia` is still used for the tool-output path a Hermes producer writes, where the
   * name is known and the check is worth having.
   *
   * Called after the stream is finished and never awaited by it. A failure is logged with the reason
   * the server gave, because the person was told a file was coming: the next place to look is that
   * log line, not the answer they already have.
   */
  async #deliverMedia(options: {
    run: { threadId: string; runId: string };
    mapper: HermesEventMapper;
    runToken?: string;
    botId?: string;
  }): Promise<void> {
    if (!this.#files) return;
    const paths = options.mapper.mediaPaths;
    if (paths.length === 0) return;
    if (!options.runToken) {
      this.#log({
        type: "bridge.file.skipped",
        runId: options.run.runId,
        threadId: options.run.threadId,
        reason: "no run assertion",
        files: paths.length,
      });
      return;
    }
    /*
     * THE FOLDERS COME FROM THE BOT'S OWN PROFILE, recomputed here rather than trusted from anything
     * in the answer. A run that names a Bot gets that Bot's three folders; a run that names none gets
     * an empty list, which refuses every delivery.
     */
    const roots =
      this.#config.hermesProfilesHome && options.botId
        ? sharedFileRoots({
            home: this.#config.hermesProfilesHome,
            botId: options.botId,
          })
        : [];
    for (const path of paths) {
      const result = await this.#files
        .deliver({
          run: options.runToken,
          threadId: options.run.threadId,
          roots,
          path,
        })
        .catch((error: unknown): { ok: false; reason: string } => ({
          ok: false,
          reason: error instanceof Error ? error.message : "delivery failed",
        }));
      if (result.ok) {
        this.#log({
          type: "bridge.file.delivered",
          runId: options.run.runId,
          threadId: options.run.threadId,
          fileId: result.id,
          name: result.name,
          size: result.size,
        });
      } else {
        this.#log({
          type: "bridge.file.failed",
          runId: options.run.runId,
          threadId: options.run.threadId,
          reason: result.reason,
        });
      }
    }
  }

  #record(
    runToken: string | undefined,
    status: HermesRunStatus,
    extra: {
      hermesRunId?: string;
      sessionId?: string;
      lastSeq?: number;
      approvalId?: string;
      error?: string;
    } = {},
  ): void {
    if (!this.#runs || !runToken) return;
    void this.#runs
      .register({ run: runToken, status, ...extra })
      .catch((error: unknown) => {
        this.#log({
          type: "bridge.run-record-failed",
          status,
          code: error instanceof Error ? error.message : "unexpected",
        });
      });
  }

  /**
   * Takes the Bot's profile lease for this run and renews it while the run lives. A run with no
   * journal, or no signed run context, takes no lease: nothing durable can be checked for it. Waits
   * for a lease another run of the same Bot holds, up to `leaseWaitMs`, then answers `agent_busy`.
   */
  async #holdProfile(
    runToken: string | undefined,
    messageId: string | undefined,
  ): Promise<
    { ok: true; hold?: ProfileHold } | { ok: false; response: Response }
  > {
    const journal = this.#runs;
    if (!journal || !runToken) return { ok: true };
    const deadline = this.#now() + this.#leaseWaitMs;
    for (;;) {
      let attempt: LeaseAttempt;
      try {
        attempt = await journal.acquireLease(runToken, messageId);
      } catch {
        return {
          ok: false,
          response: json(
            503,
            {
              error: "The run journal is unavailable. Try again shortly.",
              code: "journal_unavailable",
            },
            { "retry-after": "1" },
          ),
        };
      }
      if (attempt.state === "acquired") break;
      // Another run is parked on a person's approval: waiting would only hide the reason.
      if (attempt.waitingForApproval)
        return {
          ok: false,
          response: json(
            409,
            {
              error:
                "The agent is waiting for an approval in another conversation.",
              code: "waiting_for_approval",
              ...(attempt.threadId ? { threadId: attempt.threadId } : {}),
            },
            { "retry-after": "1" },
          ),
        };
      if (this.#now() >= deadline)
        return {
          ok: false,
          response: json(
            503,
            {
              error: "The agent is busy with another run. Try again shortly.",
              code: "agent_busy",
            },
            { "retry-after": "1" },
          ),
        };
      await this.#sleep(LEASE_POLL_MS);
    }
    // Renewal runs for as long as the hold does, including while the run waits for an approval:
    // the lease ends only when this process stops renewing it (it died, or the run ended).
    let stopped = false;
    const renew = (waitingForApproval?: boolean) => {
      journal.renewLease(runToken, waitingForApproval).then(
        (renewed) => {
          if (renewed || stopped) return;
          clearInterval(timer);
          this.#log({ type: "bridge.lease.lost" });
        },
        () => this.#log({ type: "bridge.lease.renew_failed" }),
      );
    };
    const timer = setInterval(() => renew(), this.#leaseRenewMs);
    timer.unref?.();
    return {
      ok: true,
      hold: {
        setWaiting: (waiting) => {
          if (!stopped) renew(waiting);
        },
        stop: () => {
          if (stopped) return;
          stopped = true;
          clearInterval(timer);
          journal
            .releaseLease(runToken)
            .catch(() => this.#log({ type: "bridge.lease.release_failed" }));
        },
      },
    };
  }

  /**
   * Gives the Bot's lease back once the run is over. A run parked on an approval keeps it: the
   * approval's answer, its expiry, or the run's end is what settles it.
   */
  #settleHold(threadId: string): void {
    if (this.#pending.has(threadId)) return;
    const hold = this.#holds.get(threadId);
    this.#holds.delete(threadId);
    hold?.stop();
  }

  #acquire(threadId: string): (() => void) | undefined {
    if (this.#activeThreads.has(threadId)) return undefined;
    if (this.#active >= this.#config.maxConcurrent) return undefined;
    this.#active += 1;
    this.#activeThreads.add(threadId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#active -= 1;
      this.#activeThreads.delete(threadId);
    };
  }

  #busy(threadId: string): Response {
    if (this.#activeThreads.has(threadId))
      return json(409, {
        error: "This conversation is already running.",
        code: "thread_busy",
      });
    return json(
      429,
      {
        error: "Too many runs at once. Try again shortly.",
        code: "too_many_runs",
      },
      { "retry-after": "1" },
    );
  }

  #upstreamFailure(error: unknown): Response {
    if (error instanceof HermesError) {
      this.#log({
        type: "bridge.upstream.error",
        status: error.status,
        code: error.code,
        message: redact(error.message, [this.#config.hermesApiKey]).slice(
          0,
          200,
        ),
      });
      return json(error.status === 404 ? 404 : 502, {
        error: error.message,
        code: error.code ?? "hermes_error",
      });
    }
    this.#log({ type: "bridge.error", code: "unexpected" });
    return json(502, {
      error: "The Hermes agent could not be reached.",
      code: "unreachable",
    });
  }

  #oneShot(
    run: { threadId: string; runId: string },
    events: AguiEvent[],
  ): Response {
    const all: AguiEvent[] = [
      { type: "RUN_STARTED", threadId: run.threadId, runId: run.runId },
      ...events,
    ];
    return new Response(
      all.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
      { headers: SSE_HEADERS },
    );
  }

  #stream(
    request: Request,
    options: {
      run: { threadId: string; runId: string };
      hermesRunId: string;
      fromSeq: number;
      mapper: HermesEventMapper;
      release: () => void;
      announceStart: boolean;
      decision?: { id: string; choice: string };
      /** The run's signed assertion, held only for the MCP proxy while the run is live. */
      runToken?: string;
      /** The Hermes profile this run was started in; absent means the default client. */
      profile?: string;
      /**
       * The Bot this run is for, whose profile decides which folders a delivered file may come from
       * (`F1`). Absent leaves the delivery with no roots, which refuses every file.
       */
      botId?: string;
    },
  ): Response {
    if (options.runToken)
      this.#runTokens.set(options.run.threadId, options.runToken);
    else this.#runTokens.delete(options.run.threadId);
    const encoder = new TextEncoder();
    const abort = new AbortController();
    const state = { closed: false };
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    let timedOut = false;
    const send = (event: AguiEvent): void => {
      if (state.closed || !controller) return;
      try {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
        );
      } catch {
        state.closed = true;
      }
    };
    const close = (): void => {
      if (state.closed) return;
      state.closed = true;
      try {
        controller?.close();
      } catch {
        // Already closed by the client.
      }
    };
    const stop = (): void => {
      void this.#stop(options.hermesRunId);
    };
    const onAbort = (): void => {
      abort.abort();
    };
    request.signal.addEventListener("abort", onAbort);
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
      for (const event of options.mapper.close()) send(event);
      send({
        type: "CUSTOM",
        name: "hermes.run.status",
        value: {
          status: "timeout",
          hermesRunId: options.hermesRunId,
          sessionId: options.run.threadId,
        },
      });
      send({
        type: "RUN_ERROR",
        message: "The Hermes run took too long.",
        code: "timeout",
        threadId: options.run.threadId,
        runId: options.run.runId,
      });
      this.#record(options.runToken, "lost", {
        hermesRunId: options.hermesRunId,
        sessionId: options.run.threadId,
        lastSeq: options.fromSeq,
        error: "timeout",
      });
      stop();
      close();
    }, this.#config.runTimeoutMs);

    const stream = new ReadableStream<Uint8Array>({
      start: (streamController) => {
        controller = streamController;
        /*
         * The proxy can draw a render_ui call only while this stream is open, and only when one
         * run is live. Keep the sender here, next to the token the proxy already reads.
         */
        this.#live.set(options.run.threadId, {
          runId: options.run.runId,
          send,
          calls: 0,
        });
        void this.#pump({
          request,
          options,
          abort,
          send,
          close,
          stop,
          isTimedOut: () => timedOut,
          isClosed: () => state.closed,
          onFinished: () => {
            clearTimeout(timer);
            request.signal.removeEventListener("abort", onAbort);
            this.#runTokens.delete(options.run.threadId);
            if (
              this.#live.get(options.run.threadId)?.runId === options.run.runId
            )
              this.#live.delete(options.run.threadId);
            /*
             * THE FILES THIS RUN NAMED (`F1`), handed over after the answer is finished.
             *
             * Not awaited by the stream: the person's answer is complete and the delivery is not part
             * of it. A failure is logged and changes nothing they were told — the alternative would
             * be an answer that hangs on a 50MB copy.
             */
            void this.#deliverMedia(options);
            options.release();
          },
        });
      },
    });
    return new Response(stream, { headers: SSE_HEADERS });
  }

  async #pump(input: {
    request: Request;
    options: {
      run: { threadId: string; runId: string };
      hermesRunId: string;
      fromSeq: number;
      mapper: HermesEventMapper;
      announceStart: boolean;
      decision?: { id: string; choice: string };
      runToken?: string;
      profile?: string;
    };
    abort: AbortController;
    send: (event: AguiEvent) => void;
    close: () => void;
    stop: () => void;
    isTimedOut: () => boolean;
    isClosed: () => boolean;
    onFinished: () => void;
  }): Promise<void> {
    const { run, hermesRunId, fromSeq, mapper } = input.options;
    let terminal = false;
    let lastSeq = fromSeq;
    const journalStatus = (
      value:
        | "running"
        | "waiting_approval"
        | "completed"
        | "cancelled"
        | "failed"
        | "timeout",
    ): HermesRunStatus =>
      value === "waiting_approval"
        ? "waiting"
        : value === "completed"
          ? "completed"
          : value === "running"
            ? "running"
            : "lost";
    const status = (
      value:
        | "running"
        | "waiting_approval"
        | "completed"
        | "cancelled"
        | "failed"
        | "timeout",
      extra: Record<string, unknown> = {},
    ) => {
      input.send({
        type: "CUSTOM",
        name: "hermes.run.status",
        value: {
          status: value,
          hermesRunId,
          sessionId: run.threadId,
          ...extra,
        },
      });
      this.#record(input.options.runToken, journalStatus(value), {
        hermesRunId,
        sessionId: run.threadId,
        lastSeq,
        ...(value === "cancelled" || value === "failed" || value === "timeout"
          ? { error: value }
          : {}),
      });
    };
    const cancelled = () => {
      if (terminal) return;
      terminal = true;
      status("cancelled");
      input.send({
        type: "RUN_FINISHED",
        threadId: run.threadId,
        runId: run.runId,
        outcome: { type: "cancelled" },
      });
    };
    try {
      input.send({
        type: "RUN_STARTED",
        threadId: run.threadId,
        runId: run.runId,
      });
      status("running");
      if (input.options.announceStart)
        input.send({
          type: "CUSTOM",
          name: "hermes.run.started",
          value: { hermesRunId, sessionId: run.threadId },
        });
      if (input.options.decision)
        input.send({
          type: "CUSTOM",
          name: "hermes.approval.resolved",
          value: input.options.decision,
        });

      for await (const event of this.#hermesFor(
        input.options.profile ?? this.#profileOfRun.get(hermesRunId),
      ).events(hermesRunId, input.abort.signal)) {
        if (input.isClosed() || input.abort.signal.aborted) break;
        const seq = asNumber(event.seq);
        if (seq !== undefined && seq <= lastSeq) continue;
        if (seq !== undefined) lastSeq = seq;
        const mapped = mapper.push(event);
        for (const output of mapped.events) {
          if (output.type === "RUN_FINISHED") {
            const outcome = output.outcome as { type?: string } | undefined;
            status(
              outcome?.type === "interrupt" ? "waiting_approval" : "completed",
            );
          } else if (output.type === "RUN_ERROR") {
            status("failed", {
              ...(typeof output.code === "string" ? { code: output.code } : {}),
            });
          }
          input.send(output);
        }
        if (mapped.approval) {
          terminal = true;
          // Parked on a person's answer: the lease stays with this run, and a new turn is told why.
          this.#holds.get(run.threadId)?.setWaiting(true);
          this.#pending.set(run.threadId, {
            threadId: run.threadId,
            hermesRunId,
            interruptId: mapped.approval.promptId,
            promptId: mapped.approval.promptId,
            ...(mapped.approval.executionGeneration === undefined
              ? {}
              : {
                  executionGeneration: mapped.approval.executionGeneration,
                }),
            lastSeq,
            sessionId: run.threadId,
            createdAt: this.#now(),
            choices: mapped.approval.choices,
            command: mapped.approval.command,
            description: mapped.approval.description,
            ...(input.options.runToken
              ? { runToken: input.options.runToken }
              : {}),
          });
          this.#log({
            type: "bridge.approval.requested",
            approvalId: mapped.approval.promptId,
            threadId: run.threadId,
            hermesRunId,
            preview: redactedPreview(mapped.approval.command, 120, [
              this.#config.hermesApiKey,
            ]),
          });
          return;
        }
        if (mapper.stopped) {
          terminal = true;
          this.#record(input.options.runToken, "lost", {
            hermesRunId,
            sessionId: run.threadId,
            lastSeq,
            error: "stopped",
          });
          input.stop();
          return;
        }
        if (mapper.finished) {
          terminal = true;
          return;
        }
      }
      if (!terminal && !input.request.signal.aborted && !input.isTimedOut()) {
        for (const output of mapper.close()) input.send(output);
        status("failed", { code: "run_ended" });
        input.send({
          type: "RUN_ERROR",
          message: "The Hermes run ended without a result.",
          code: "run_ended",
          threadId: run.threadId,
          runId: run.runId,
        });
      }
      if (input.request.signal.aborted) {
        cancelled();
        input.stop();
      }
    } catch (error) {
      if (input.request.signal.aborted) {
        cancelled();
        input.stop();
        return;
      }
      if (input.isTimedOut()) return;
      this.#log({
        type: "bridge.run.error",
        threadId: run.threadId,
        hermesRunId,
        code: error instanceof HermesError ? error.code : "unexpected",
        message: redact(
          error instanceof Error ? error.message : String(error),
          [this.#config.hermesApiKey],
        ).slice(0, 200),
      });
      for (const output of mapper.close()) input.send(output);
      status("failed", {
        code: error instanceof HermesError ? error.code : "hermes_error",
      });
      input.send({
        type: "RUN_ERROR",
        message:
          error instanceof HermesError
            ? error.message
            : "The Hermes agent could not be reached.",
        code: "hermes_error",
        threadId: run.threadId,
        runId: run.runId,
      });
      input.stop();
    } finally {
      input.close();
      input.onFinished();
    }
  }

  async #stop(hermesRunId: string): Promise<void> {
    try {
      await this.#hermesFor(this.#profileOfRun.get(hermesRunId)).stopRun(
        hermesRunId,
      );
    } catch (error) {
      this.#log({
        type: "bridge.stop.error",
        hermesRunId,
        code: error instanceof HermesError ? error.code : "unexpected",
      });
    }
  }
}

export function createBridgeHandler(
  config: BridgeConfig,
  deps: BridgeDeps,
): (request: Request) => Promise<Response> {
  const bridge = new HermesBridge(config, deps);
  return (request) => bridge.handle(request);
}
