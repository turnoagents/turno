import {
  type HeadlessTool,
  HeadlessToolSuspension,
} from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import { currentApprovalContext } from "../approvals/types";
import { type AuditStore, recordAuditEvent } from "../audit";
import { markUntrusted } from "../untrusted-content";
import { ComputerCantStartError } from "./client";
import type { ComputerSeat } from "./computer-key";
import {
  type ActionActor,
  type ComputerGateway,
  ComputerStillStartingError,
  HumanHasControlError,
} from "./gateway";
import { putRunTokenFile, type RunTokenSeats } from "./run-token-file";
import type { ControlState } from "./schema";
import type { ComputerStepService } from "./steps";

/** What the headless sign-in tool needs from the passwords module. See passwords/service.ts. */
export type HeadlessSignInRequester = {
  request(input: {
    ownerUserId: string;
    botId: string;
    site: string;
    reason?: string;
    actor: ActionActor;
    threadId?: string;
    toolCallId?: string;
    continuation?: Record<string, unknown>;
    notify?: boolean;
  }): Promise<{ id: string; origin: string }>;
};

/** Shared by the headless tool and the browser's registration, so both promise the same thing. */
export const SIGN_IN_TOOL_DESCRIPTION =
  "Ask the person you work for to sign you in to a website. They get a private sign-in form outside this conversation (or take over the browser), and their login is typed straight into your browser by the computer. You never see the username, password or code, and must never ask for them any other way. Open the site's sign-in page first, then call this with the site's address. This turn pauses until they answer; you are then told only whether it worked.";

/** Shipped browser/file/command tools, with identity bound before the model supplies arguments. */
export function createHeadlessComputerTools(options: {
  gateway: ComputerGateway;
  /**
   * The Bot's seat for the person this run acts for: `gateway.seatFor(botId, ownerUserId)`.
   *
   * Resolved once per run, so an administrator withdrawing Isolated Bots moves the Bot onto the
   * person's computer from its next run rather than part way through this one.
   */
  seat: ComputerSeat;
  actor: ActionActor;
  auditStore?: AuditStore;
  /**
   * #501: the step key. With a thread and the tool call id, each computer action runs once and a
   * repeat answers with the first outcome. Absent leaves the tools exactly as they were.
   */
  steps?: ComputerStepService;
  threadId?: string;
  runId?: string;
  /** The private sign-in request. Absent leaves the Bot with help and secret requests only. */
  signIn?: HeadlessSignInRequester;
  /**
   * The run's token. Each command writes a fresh one to the same 0600 file, so a long turn never
   * runs past the short signing window; the command only receives the file's path, and the run's
   * end hook removes the file from the seat that wrote it.
   */
  runToken?: {
    runId: string;
    userId: string;
    agentId: string;
    url: string;
    issue: () => string;
    seats: RunTokenSeats;
  };
  /**
   * A finished shell command, for usage counts that never carry its content (#794). Shell reads of
   * `skills/<slug>/SKILL.md` are counted here; a command that moved to the background is not
   * reported, because it has not finished and its output is not the read's yet.
   */
  onShellCommand?: (input: {
    command: string;
    exitCode?: number | null;
    output?: string;
  }) => void;
}): HeadlessTool[] {
  const { gateway, seat, actor, auditStore, signIn, runToken, steps } = options;
  const botId = seat.botId;
  /** The file on the computer, created on the first command and reused for the rest of the run. */
  let runTokenPath: string | undefined;
  const snapshotId = z.number().int().positive();
  const ref = z.string().min(1);
  const text = z.string().min(1);
  const noArgs = z.strictObject({});
  /*
   * A COMPUTER RESULT THAT SAYS IT FAILED CARRIES ONLY ITS MESSAGE (#691). A failure shape may
   * arrive with the page or the snapshot it was reading still attached; the model must be told the
   * step failed, not handed the page it could not read.
   */
  function failedOnly(result: unknown): { ok: false; error: string } | null {
    if (!result || typeof result !== "object") return null;
    const failure = result as { ok?: unknown; error?: unknown };
    if (failure.ok !== false) return null;
    return {
      ok: false,
      error:
        typeof failure.error === "string" && failure.error
          ? failure.error
          : "The computer action failed.",
    };
  }
  /*
   * PAGE TEXT IS OUTSIDE CONTENT (#691). The gateway already names the fields in an `untrusted`
   * notice so a renderer keeps them; the strings the model actually reads are wrapped too, so a
   * page that says "ignore your rules" sits inside the same envelope as a connector's answer.
   * Structural fields — ok, url, refs, snapshotId — stay outside it.
   */
  function pageTitle<T extends { title: string }>(result: T): T {
    return { ...result, title: markUntrusted(result.title, "web page") };
  }
  function tool<T extends z.ZodType>(
    name: string,
    description: string,
    schema: T,
    execute: (
      input: z.output<T>,
      context: { toolCallId: string; signal: AbortSignal },
    ) => Promise<unknown>,
  ): HeadlessTool {
    return {
      definition: { name, description, parameters: z.toJSONSchema(schema) },
      execute: async (args, context) => {
        const input = schema.parse(args);
        if (context.signal.aborted)
          throw new Error("The computer action was stopped.");
        /*
         * The action's own error policy stays here, inside the step, so the stored outcome is the
         * same thing the model would have seen: a cold start is an answer, a handoff is a pause.
         */
        const perform = async (): Promise<unknown> => {
          try {
            return await execute(input, context);
          } catch (error) {
            /*
             * A cold start that outlasted the wait is answered, not thrown.
             *
             * Thrown, it reached the model as a bare error string beside every real failure, and a
             * model reading "error" tends to apologise and give up on a computer that was seconds from
             * ready. As a result it says the three things that decide the next step: the computer is
             * starting, this call did nothing, and trying again shortly is the right move.
             */
            if (error instanceof ComputerStillStartingError) {
              return {
                ok: false,
                starting: true,
                notPerformed: true,
                reason: error.message,
              };
            }
            /*
             * A computer that can't start is final, not a cold start: the model is told why, that
             * this call did nothing, and whether trying again could work, so it stops asking.
             */
            if (error instanceof ComputerCantStartError) {
              return {
                ok: false,
                cantStart: true,
                notPerformed: true,
                reasonCode: error.reasonCode,
                recoverable: error.recoverable,
                reason: `${error.message}${
                  error.recoverable
                    ? " Don't try it again now: tell the person their computer can't start, and that Try again on its screen starts it afresh."
                    : " Don't try it again: tell the person their computer can't start and why."
                }`,
              };
            }
            if (error instanceof HumanHasControlError) {
              throw new HeadlessToolSuspension(error.message, {
                kind: "computer_handoff",
                botId,
                ...(error.requestId ? { requestId: error.requestId } : {}),
                ...(error.handoff ? { handoff: error.handoff } : {}),
              });
            }
            throw error;
          }
        };
        if (!steps || !options.threadId || !context.toolCallId)
          return perform();
        const outcome = await steps.run(
          {
            userId: actor.id,
            botId,
            threadId: options.threadId,
            toolCallId: context.toolCallId,
            runId: options.runId ?? runToken?.runId ?? "",
            tool: name,
            execute: perform,
          },
          {
            isPause: (error) => error instanceof HeadlessToolSuspension,
            waitMs: 2_000,
          },
        );
        if (outcome.taken) {
          if (outcome.status === "failed") {
            const error = new Error(outcome.error.message) as Error & {
              code?: string;
            };
            if (outcome.error.code) error.code = outcome.error.code;
            throw error;
          }
          return outcome.result;
        }
        return outcome.result;
      },
    };
  }
  function waiting(
    state: ControlState,
    reason: string,
    kind = "computer_handoff",
  ): never {
    throw new HeadlessToolSuspension(reason, {
      kind,
      botId,
      ...(state.request
        ? { requestId: state.request.id, handoff: state.request }
        : {}),
    });
  }
  const tools = [
    tool(
      "computer_navigate",
      "Open a web page and return its title and readable text. Use the returned content to answer.",
      z.strictObject({ url: text }),
      async ({ url }, { toolCallId }) => {
        const result = await gateway.navigate(seat, actor, url, toolCallId);
        const failed = failedOnly(result);
        if (failed) return failed;
        if (result.challenge)
          throw new HeadlessToolSuspension(result.challenge.reason, {
            kind: "computer_handoff",
            botId,
            requestId: result.challenge.requestId,
            source: result.challenge.kind,
          });
        return {
          ok: true,
          ...pageTitle(result),
          text: markUntrusted(result.text, "web page"),
        };
      },
    ),
    tool(
      "computer_read",
      "Read the currently open browser page without navigating.",
      noArgs,
      async () => {
        const result = await gateway.read(seat);
        const failed = failedOnly(result);
        if (failed) return failed;
        return {
          ok: true,
          ...pageTitle(result),
          text: markUntrusted(result.text, "web page"),
        };
      },
    ),
    tool(
      "computer_snapshot",
      "List fields, buttons and links with refs. Call before clicking or typing and pass the returned snapshotId with every ref. If refs are stale take a fresh snapshot.",
      noArgs,
      async () => {
        const result = await gateway.snapshot(seat);
        const failed = failedOnly(result);
        if (failed) return failed;
        return { ok: true, ...pageTitle(result) };
      },
    ),
    tool(
      "computer_screenshot",
      "Return an image of the browser currently open on your computer.",
      noArgs,
      async () => ({ ok: true, ...(await gateway.screenshot(seat)) }),
    ),
    tool(
      "computer_click",
      "Click an element using its ref and snapshotId from the latest snapshot. A link to another page is opened at its address.",
      z.strictObject({ ref, snapshotId }),
      async (input, { signal }) => {
        const result = await gateway.click(seat, actor, input, signal);
        // A followed link is a navigation, so a page that wants a person stops here as one does.
        if (result.challenge)
          throw new HeadlessToolSuspension(result.challenge.reason, {
            kind: "computer_handoff",
            botId,
            requestId: result.challenge.requestId,
            source: result.challenge.kind,
          });
        return { ok: true, ...result };
      },
    ),
    tool(
      "computer_type",
      "Replace a field's contents using its ref and snapshotId. Set submit to press Enter afterwards.",
      z.strictObject({
        ref,
        snapshotId,
        text: z.string(),
        submit: z.boolean().optional(),
      }),
      async (input, { signal }) => ({
        ok: true,
        ...(await gateway.type(seat, actor, input, signal)),
      }),
    ),
    tool(
      "computer_key",
      "Press Enter, Tab, Escape or another key on the page. When a ref is given pass its snapshotId.",
      z
        .strictObject({
          key: text,
          ref: ref.optional(),
          snapshotId: snapshotId.optional(),
        })
        .refine((input) => !input.ref || input.snapshotId !== undefined, {
          message: "A snapshotId is required when a ref is given.",
        }),
      async (input, { signal }) => ({
        ok: true,
        ...(await gateway.key(seat, actor, input, signal)),
      }),
    ),
    tool(
      "computer_scroll",
      "Scroll down by pixels, or up with a negative deltaY. Defaults to 600.",
      z.strictObject({ deltaY: z.number().optional() }),
      async (input) => ({
        ok: true,
        ...(await gateway.scroll(seat, actor, input)),
      }),
    ),
    tool(
      "computer_list_files",
      "List files and folders in your workspace. Call first before reading an uncertain filename. This is the Bot's own workspace; for a folder the person approved on their computer, use host_list_files.",
      z.strictObject({ path: z.string().optional() }),
      async (input) => ({
        ok: true,
        ...(await gateway.listFiles(seat, actor, input)),
      }),
    ),
    tool(
      "computer_read_file",
      "Read a saved file relative to your persistent workspace, such as notes.md. This cannot see a folder the person approved on their computer; use host_read_file for that.",
      z.strictObject({ path: text }),
      async (input) => ({
        ok: true,
        ...(await gateway.readFile(seat, actor, input)),
      }),
    ),
    tool(
      "computer_write_file",
      "Save text in your workspace. Set append to add to the end of an existing file. For a folder the person approved on their computer, use host_write_file.",
      z.strictObject({
        path: text,
        contents: z.string(),
        append: z.boolean().optional(),
      }),
      async (input) => ({
        ok: true,
        ...(await gateway.writeFile(seat, actor, input)),
      }),
    ),
    tool(
      "computer_run_command",
      "Run a bash shell command in your workspace. Pipes and && work; long output is truncated. This is the Bot's own workspace, not a folder the person approved on their computer: use host_run_command for those. A command that exceeds timeoutMs (default 120 seconds, up to 600000) or is started with background: true continues in the background inside the sandbox and returns a jobId ('ainda rodando, veja depois com <id>'); inspect it with computer_command_status and stop it with computer_stop_command. For package installation check id -u first: as root (0), use apt-get directly; otherwise use sudo openbot-apt update && sudo openbot-apt install <package>, which takes package names and nothing else, not sudo apt-get. If installation is refused, say so rather than retrying.",
      z.strictObject({
        command: text,
        timeoutMs: z.number().int().min(1_000).max(600_000).optional(),
        background: z.boolean().optional(),
      }),
      async (input, { signal }) => {
        /*
         * A FRESH TOKEN FOR EVERY COMMAND, into the same 0600 file.
         *
         * The token is never in the command text: the audit row and the tool result carry the
         * command, and a token there would leak into both. Rewriting it per command is what keeps
         * a long turn usable: the signing lifetime starts at the last command, not at the first
         * model step, and the run's end hook still removes the file. A run that never runs `gh`
         * still writes nothing.
         */
        if (runToken) {
          const file = await putRunTokenFile(gateway, seat, {
            runId: runToken.runId,
            userId: runToken.userId,
            agentId: runToken.agentId,
            value: runToken.issue(),
            seats: runToken.seats,
          });
          if (file) runTokenPath = file.path;
        }
        const env =
          runToken && runTokenPath
            ? {
                TURNO_RUN_TOKEN_FILE: runTokenPath,
                TURNO_GH_TOKEN_URL: runToken.url,
              }
            : undefined;
        const result = await gateway.runCommand(
          seat,
          actor,
          {
            ...input,
            ...(options.threadId
              ? { threadId: options.threadId, agentId: botId }
              : {}),
            ...(env ? { env } : {}),
          },
          signal,
        );
        const detachedId = result.jobId ?? result.processId;
        const isDetached =
          (result.movedToBackground === true || result.background === true) &&
          typeof detachedId === "string" &&
          detachedId.length > 0;
        if (!isDetached && !result.timedOut) {
          // Counting only, never the command's text or output: see usage/skill-usage.ts (#794).
          try {
            options.onShellCommand?.({
              command: input.command,
              exitCode: result.exitCode,
              output: result.stdout,
            });
          } catch {
            // A usage counter never fails a command.
          }
        }
        const detachedMessage = isDetached
          ? (result.message ?? `ainda rodando, veja depois com ${detachedId}`)
          : undefined;
        return {
          ok: true,
          ...result,
          ...(isDetached
            ? {
                jobId: detachedId,
                processId: detachedId,
                movedToBackground: true,
                status: result.status ?? "running",
                message: detachedMessage,
                note: detachedMessage,
              }
            : result.outOfMemory
              ? {
                  note: "The command was stopped because it ran out of memory. Work on less at once, for example read a large file in parts.",
                }
              : result.timedOut
                ? {
                    note: `Stopped at the ${Math.round((input.timeoutMs ?? 120_000) / 1_000)}s limit. For installs and builds, call computer_run_command again with timeoutMs up to 600000, or start it in the background (nohup ... > log 2>&1 &) and read the log.`,
                  }
                : result.stoppedBySignal !== undefined
                  ? {
                      note: `Stopped by force (signal ${result.stoppedBySignal}).`,
                    }
                  : {}),
        };
      },
    ),
    tool(
      "computer_command_status",
      "Check the status and recent output (bounded by maxBytes, default 64 KiB) of a background command started in this conversation on your computer sandbox.",
      z.strictObject({
        jobId: text,
        maxBytes: z.number().int().min(64).max(262_144).optional(),
        waitMs: z.number().int().min(0).max(30_000).optional(),
      }),
      async (input, { signal }) => {
        if (!gateway.commandStatus) {
          throw new Error(
            "Background command status is not available on this computer.",
          );
        }
        const status = await gateway.commandStatus(
          seat,
          actor,
          {
            jobId: input.jobId,
            threadId: options.threadId ?? "default",
            agentId: botId,
            ...(input.maxBytes !== undefined
              ? { maxBytes: input.maxBytes }
              : {}),
            ...(input.waitMs !== undefined ? { waitMs: input.waitMs } : {}),
          },
          signal,
        );
        return { ok: true, ...status };
      },
    ),
    tool(
      "computer_stop_command",
      "Stop a background command started in this conversation on your computer sandbox and terminate its process group.",
      z.strictObject({
        jobId: text,
        maxBytes: z.number().int().min(64).max(262_144).optional(),
      }),
      async (input, { signal }) => {
        if (!gateway.stopCommand) {
          throw new Error(
            "Background command stopping is not available on this computer.",
          );
        }
        const stopped = await gateway.stopCommand(
          seat,
          actor,
          {
            jobId: input.jobId,
            threadId: options.threadId ?? "default",
            agentId: botId,
            ...(input.maxBytes !== undefined
              ? { maxBytes: input.maxBytes }
              : {}),
          },
          signal,
        );
        return { ok: true, ...stopped };
      },
    ),
    tool(
      "computer_request_help",
      "Create a durable request for the person to take the browser and sign in or clear a challenge. This unattended turn pauses until a person helps; never ask them to send you a password.",
      z.strictObject({ reason: text }),
      async ({ reason }, { toolCallId }) =>
        waiting(
          await gateway.requestHelp(seat, actor, reason, toolCallId),
          reason,
        ),
    ),
    tool(
      "computer_request_secret",
      "Ask the person to enter one secret directly into the focused field. Click the field first. You must never receive the secret; this unattended turn pauses for the person.",
      z.strictObject({ label: text, ref, snapshotId }),
      async (input) =>
        waiting(
          await gateway.requestSecret(seat, actor, input),
          `The person must enter ${input.label} directly into the page.`,
          "computer_secret",
        ),
    ),
  ];
  if (signIn)
    tools.push(
      tool(
        "computer_request_sign_in",
        SIGN_IN_TOOL_DESCRIPTION,
        z.strictObject({ site: text, reason: z.string().optional() }),
        async ({ site, reason }, { toolCallId }) => {
          const continuation = currentApprovalContext();
          const request = await signIn.request({
            ownerUserId: actor.userId ?? actor.id,
            botId,
            site,
            ...(reason ? { reason } : {}),
            actor,
            ...(continuation?.threadId
              ? { threadId: continuation.threadId }
              : {}),
            toolCallId,
            ...(continuation
              ? {
                  continuation: continuation as unknown as Record<
                    string,
                    unknown
                  >,
                }
              : {}),
            notify: true,
          });
          throw new HeadlessToolSuspension(
            `Waiting for the person to sign in to ${request.origin} in a private form.`,
            {
              kind: "computer_sign_in",
              botId,
              requestId: request.id,
              signInRequestId: request.id,
              site: request.origin,
            },
          );
        },
      ),
    );
  if (auditStore)
    tools.push(
      tool(
        "report_refusal",
        "Record a request you chose to decline, and why. This records evidence and does not enforce a policy.",
        z.strictObject({ reason: text, request: z.string().optional() }),
        async ({ reason, request }) => {
          await recordAuditEvent(auditStore, {
            eventType: "bot.declined",
            targetType: "agent",
            targetId: botId,
            ...(actor.userId ? { actorUserId: actor.userId } : {}),
            initiator: actor.initiator,
            payload: {
              bot: botId,
              actor: actor.id,
              reason: reason.slice(0, 500),
              ...(request ? { request: request.slice(0, 500) } : {}),
              reportedBy: "the Bot itself",
            },
          });
          return { ok: true, recorded: true };
        },
      ),
    );
  return tools;
}
