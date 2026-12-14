/**
 * Running one firing of a routine with nobody's browser open.
 *
 * A turn normally has a person in front of it: their browser runs the agent, sees the reply, and
 * tells the server what was said, which is what moves the channel to the top of their roster and
 * lights the unread dot. A routine has none of that, so this file does that last step itself —
 * `recordActivity` — and it is the only place a headless turn does, which is why there is exactly
 * one of those calls per successful firing here and why the tests count them.
 *
 * TWO LEDGERS, AND THEY ARE NOT THE SAME LEDGER.
 *
 * The queue's attempt count (`server/src/work/queue.ts`) bounds retries of ONE FIRING: a consumer
 * that died mid-turn, a runner that is flapping, a lease that stopped being renewed. It answers
 * "how many times have we handed this one due moment out?".
 *
 * The fatigue rule below counts CONSECUTIVE FIRINGS THAT FAILED, in `routine_runs`, across days.
 * It answers "is this routine still worth firing at all?" — a Notion token that expired in March
 * fails every night, and no number of retries of any one night's firing will fix it.
 *
 * Conflating them is how a broken routine either spams a channel — a per-attempt notification
 * posting three times for one bad night — or retries for ever, because a rule counting attempts
 * within a firing never sees the routine that fails cleanly, once, every single night.
 */

import { DELEGATION_REVOKED } from "@openbot/shared/delegated-routine";
import {
  type ModelFallbackLocale,
  routinePlanFailure,
} from "@openbot/shared/model-fallback";
import {
  ROUTINE_AGENT_UNREACHABLE,
  routineAgentUnreachable,
} from "@openbot/shared/routine-failure";
import type { LoopSignal } from "@openbot/shared/run-notices";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { TURN_LIMITS } from "@openbot/toolkit/limits";
import { EmptyTurnError, type TurnRunner } from "@openbot/toolkit/run-turn";
import { BOT_PAUSED_REASON, isBotPaused } from "../agents/lifecycle";
import type { AgentActor } from "../agents/profile-types";
import { BotUnreachableError } from "../agents/unreachable";
import type { ChannelStore } from "../channels/routes";
import { scrubCommand } from "../telemetry/scrub";
import { emitInternalAutomationEvent } from "../automations/events";
import type { RoutineStore } from "./store";

export type RoutineRunner = { run(routineRunId: string): Promise<void> };

/**
 * How much of a failure's reason the channel notification carries.
 *
 * `recordActivity` caps its preview at 200 code points on its own, so this is not about safety, it
 * is about the sentence surviving: the prefix plus this much reason still fits, so the roster shows
 * a failure that says what failed rather than a truncated "This routine failed: Error: could not…".
 * The whole message is on the run row for anybody who wants all of it.
 */
const MAX_NOTIFIED_REASON = 160;

/**
 * What "one short paragraph" means on the run row: the Routines page shows it beside the status,
 * not as the conversation. Code points, like every other cap here, so an emoji is never split.
 */
const MAX_RUN_SUMMARY = 280;

/** Consecutive failed firings after which a routine stops being fired at all. */
const FATIGUE_LIMIT = 10;

/**
 * The first sentence of the first paragraph, stripped of secrets and capped.
 *
 * The same `scrubCommand` the import uses, so a key the model repeated back is not copied into the
 * run row. A reply with no sentence punctuation keeps its first paragraph; an empty reply has no
 * summary at all.
 */
function summaryOf(text: string): string | undefined {
  const paragraph =
    scrubCommand(text)
      .split(/\n\s*\n/, 1)[0]
      ?.trim() ?? "";
  if (!paragraph) return undefined;
  const firstSentence =
    paragraph.match(/^.+?[.!?…](?=\s|$)/u)?.[0] ?? paragraph;
  const compact = firstSentence.replace(/\s+/g, " ").trim();
  const codePoints = Array.from(compact);
  return codePoints.length <= MAX_RUN_SUMMARY
    ? compact
    : `${codePoints.slice(0, MAX_RUN_SUMMARY - 1).join("")}…`;
}

const SWITCHED_OFF =
  "This routine has failed ten times in a row, so I have switched it off. Ask me to turn it back on when whatever it needs is working.";

/** Measured in code points, like every other cap in this area, so nothing is cut mid-pair. */
function shorten(reason: string): string {
  const codePoints = Array.from(reason);
  if (codePoints.length <= MAX_NOTIFIED_REASON) return reason;
  return `${codePoints.slice(0, MAX_NOTIFIED_REASON - 1).join("")}…`;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The provider refusal code a thrown run error carries, when it has one. */
function refusalCodeOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (
    let depth = 0;
    depth < 4 && current && typeof current === "object";
    depth++
  ) {
    const code = (current as { errorCode?: unknown }).errorCode;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * What the origin conversation reads when a firing failed (#553).
 *
 * A plan refusal is not "try again": the account cannot run that model, and if the failover found
 * nothing the person has to choose another model or connect an account. The sentence says that,
 * instead of the provider's English line. Other failures keep the reason, as before.
 */
function failureSentence(
  reason: string,
  code: string | undefined,
  locale: ModelFallbackLocale,
): string {
  if (code === "provider_model_not_in_plan") return routinePlanFailure(locale);
  if (code === ROUTINE_AGENT_UNREACHABLE)
    return routineAgentUnreachable(locale);
  return locale === "pt-BR"
    ? `Esta rotina falhou: ${shorten(reason)}`
    : `This routine failed: ${shorten(reason)}`;
}

/** The same switch-off, in the language of the failure line. */
function switchedOffSentence(locale: ModelFallbackLocale): string {
  return locale === "pt-BR"
    ? "Esta rotina falhou dez vezes seguidas, então eu a desliguei. Peça para religar quando o que ela precisa estiver funcionando."
    : SWITCHED_OFF;
}

export function createRoutineRunner(options: {
  routineStore: RoutineStore;
  channelStore: ChannelStore;
  runTurn: TurnRunner;
  mayRunDelegated?: (
    owner: string,
    leader: string,
    member: string,
  ) => Promise<boolean>;
  /**
   * The warning a turn left about the model it had to use instead of the Bot's saved one (#188)
   * or an account it had to move to (#553). Read once after the turn; absent leaves the reply as
   * the Bot said it.
   */
  modelNoticeForThread?: (threadId: string) => string | undefined;
  /** The language the failure line in the origin conversation is written in (#553). */
  locale?: ModelFallbackLocale;
  /** Called after a successful run of a routine linked to a Live Page (#774). */
  onPageRefresh?: (input: {
    pageId: string;
    ownerUserId: string;
    agentId: string;
    routineId: string;
    replyText: string;
  }) => Promise<void>;
}): RoutineRunner {
  const { routineStore, channelStore, runTurn } = options;
  const locale = options.locale ?? "en";

  async function runOnce(routineRunId: string): Promise<void> {
    const context = await routineStore.runContext(routineRunId);
    /*
     * A deleted routine's queued run is nobody's problem. The routine is gone, its runs cascaded
     * with it, and there is no row left to finish — so there is nothing to record and nothing to
     * say to anybody. The firing is dropped on the floor deliberately.
     */
    if (!context) return;
    /*
     * PAUSED NEVER RUNS, checked here at the moment of running rather than only when the firing was
     * offered: a person who switched the routine off after the dispatch, or a Run now that raced a
     * pause, has said what they want. Skipped, so the fatigue rule does not count it.
     */
    if (context.enabled === false) {
      await routineStore.finishRun(
        routineRunId,
        "skipped",
        "the routine is paused",
      );
      return;
    }

    const {
      routineId,
      ownerUserId,
      agentId,
      channelId,
      instruction,
      source,
      startedAt,
      scheduledFor,
      timezone,
    } = context;
    // Everything below is done AS the owner: their channel, their thread, their grants.
    const owner: AgentActor = { id: ownerUserId, role: "user" };
    /** The isolated conversation this firing runs in (#327). */
    let conversationId = channelId;

    /**
     * The sentence a late run opens with (`#138`).
     *
     * "A rotina das 03:00 rodou às 08:10 porque o computador estava desligado." Two times, both in
     * the routine's own zone: the one the person asked for, and the one it actually ran at. The
     * wording says "computador estava desligado" rather than naming a cause it cannot know — the
     * sweep only knows the occurrence was missed, not whether the Mac slept, the worker was down or
     * the deployment was restarting.
     */
    function lateNotice(): string {
      const zone = timezone || "UTC";
      const clock = (at: Date) =>
        new Intl.DateTimeFormat("pt-BR", {
          hour: "2-digit",
          minute: "2-digit",
          timeZone: zone,
        }).format(at);
      const scheduled =
        scheduledFor && !Number.isNaN(scheduledFor.getTime())
          ? clock(scheduledFor)
          : null;
      const ran = clock(startedAt ?? new Date());
      return scheduled
        ? `A rotina das ${scheduled} rodou às ${ran} porque o computador estava desligado.`
        : `Esta rotina rodou atrasada, às ${ran}, porque o computador estava desligado.`;
    }

    /** One activity record, in the channel named, from the routine's Bot. Never a throw. */
    async function sayIn(channel: string, text: string): Promise<void> {
      try {
        await channelStore.recordActivity(owner, channel, {
          text,
          agentId,
          at: new Date(),
        });
      } catch (error) {
        /*
         * A channel that cannot be written to must not turn a recorded outcome into an unrecorded
         * one. The run row is the ledger; this call is the courtesy of saying so where a person
         * will see it, and losing the courtesy is not worth losing the ledger.
         */
        console.error(
          JSON.stringify({
            type: "routine-activity-unrecorded",
            routineId,
            routineRunId,
            reason: reasonOf(error),
          }),
        );
      }
    }

    /** The running conversation: the isolated one the firing created (#327). */
    async function say(text: string): Promise<void> {
      await sayIn(conversationId, text);
    }

    if (
      context.createdByAgentId &&
      !(await options.mayRunDelegated?.(
        ownerUserId,
        context.createdByAgentId,
        agentId,
      ))
    ) {
      /*
       * A CODE, not a sentence. The run row and the line in the conversation both carry it, and the
       * app turns it into words (`ROUTINE_RUN_REASON_WORDS` in `shared/delegated-routine.ts`), so a
       * person reading in Portuguese is not handed an English sentence by the server.
       */
      await routineStore.finishRun(routineRunId, "skipped", DELEGATION_REVOKED);
      await routineStore.setEnabled(ownerUserId, routineId, false);
      await say(DELEGATION_REVOKED);
      return;
    }

    /*
     * `get` as the owner already filters soft-deleted channels and non-members, so null covers all
     * three ways this can be over: the channel was deleted, the row is gone, or the owner is no
     * longer in it. No second check, and no turn — a reply with nowhere to land is model spend for
     * nothing.
     *
     * This is why `routines.channel_id` is not a foreign key: the routine survives its channel so
     * the routines page can show it as broken, and the person can point it somewhere else.
     */
    /*
     * A NEW, ISOLATED CONVERSATION PER FIRING (#327). It is created archived, so the sidebar never
     * lists it, and the run row keeps its id for the card's "Ver execução" link. The routine's old
     * `channel_id` stays as history; no run writes into it again.
     */
    let channel: Awaited<ReturnType<ChannelStore["create"]>>;
    try {
      channel = await channelStore.create(
        owner,
        [agentId],
        undefined,
        null,
        null,
        true,
      );
    } catch {
      await routineStore.finishRun(
        routineRunId,
        "skipped",
        "the execution conversation could not be opened",
      );
      return;
    }
    /*
     * ONE RUN, ONE RESULT. The queue is at-least-once, so one firing can be dispatched twice — a
     * process that died after starting the runner, a retry whose answer was lost. The run row is
     * the claim: the first dispatch to record its execution conversation owns the firing, and a
     * later one stops here, before a turn and before a second reply. The room this loser made is
     * dropped; it never held anything.
     */
    if (!(await routineStore.claimExecutionChannel(routineRunId, channel.id))) {
      await channelStore.softDelete(owner, channel.id).catch(() => {});
      return;
    }
    conversationId = channel.id;

    // A paused Bot's firing is skipped, not failed, so a long pause never trips the fatigue rule.
    if (await isBotPaused(ownerUserId, agentId)) {
      await routineStore.finishRun(routineRunId, "skipped", BOT_PAUSED_REASON);
      return;
    }
    /*
     * The conversation shown as working while the firing runs, and told it is over once the run
     * row has its outcome. The run row is what the conversation reads "a routine is running" from
     * (see channels/working.ts), so the signal that ends it comes after `finishRun`, not after the
     * turn. Best-effort both ways: a firing is not worth failing over a dot.
     */
    await channelStore
      .signalBusy(channel.threadId, true, routineRunId)
      .catch(() => {});
    try {
      await fire(channel.threadId);
    } finally {
      await channelStore
        .signalBusy(channel.threadId, false, routineRunId)
        .catch(() => {});
    }

    async function fire(threadId: string): Promise<void> {
      let replyText: string;
      let loop: LoopSignal | undefined;
      /*
       * THE LATE RUN SAYS SO, BEFORE ITS ANSWER (`#138`, CEO 15/11).
       *
       * A routine scheduled for 03:00 that runs at 08:10 because the machine was asleep used to
       * appear with no explanation: the person saw a summary at breakfast with no way to tell it was
       * late, or that the 03:00 one had been lost. Said first, because the answer that follows is
       * what needs the context — a message before it would arrive after and read as an aside.
       *
       * The times are the row's own: `scheduledFor` comes from the routine's schedule and `now` from
       * the clock this run is happening on, formatted in the routine's timezone, which is the one the
       * person set and the one the page shows.
       */
      if (source === "schedule_late") await say(lateNotice());
      /*
       * The run row's heartbeat, so the sweep never reaps a live turn (#643). It is written at most
       * once per `TURN_LIMITS.heartbeatMs`, because the turn reports every stream event and a token
       * is not a reason to write a row per token. A read that fails is not the turn's failure.
       */
      let lastHeartbeat = 0;
      const heartbeat = () => {
        const now = Date.now();
        if (now - lastHeartbeat < TURN_LIMITS.heartbeatMs) return;
        lastHeartbeat = now;
        void routineStore.touchRun(routineRunId).catch(() => undefined);
      };
      try {
        ({ replyText, loop } = await runTurn({
          ownerUserId,
          telemetry: {
            trigger: source === "run_now" ? "human" : "routine",
            surface: source === "run_now" ? "web" : "unknown",
            rootTaskId: routineRunId,
          },
          routineId,
          agentId,
          threadId,
          instruction,
          onHeartbeat: heartbeat,
        }));
      } catch (error) {
        /*
         * A TURN THAT SAID NOTHING IS STILL A TURN THAT RAN (#633).
         *
         * The runtime reports an empty completed turn as `EmptyTurnError` because a person waiting
         * for an answer would be owed one. A routine is the exception the error itself documents:
         * "read it, nothing to report" is often the whole result, and a summary of nothing is not a
         * failure. Recorded as succeeded and with no message, so it neither speaks in the room nor
         * counts toward the fatigue rule — ten quiet mornings must not switch a routine off.
         */
        if (error instanceof EmptyTurnError) {
          await routineStore.finishRun(routineRunId, "succeeded");
          return;
        }
        if (error instanceof HeadlessToolSuspension) {
          await routineStore.finishRun(
            routineRunId,
            "waiting",
            error.message,
            error.waiting,
          );
          await say(error.message);
          return;
        }
        const reason = reasonOf(error);
        /*
         * A BOT THAT CANNOT BE REACHED IS RECORDED AS A CODE TOO (#603). Its sentence names the
         * socket's failure and the Bot, and the routines page, the calendar and the origin
         * conversation each show it in the person's language; the raw sentence is for the log.
         */
        const unreachable =
          error instanceof BotUnreachableError ||
          (error instanceof Error && error.name === "BotUnreachableError");
        const code = unreachable
          ? ROUTINE_AGENT_UNREACHABLE
          : refusalCodeOf(error);
        /*
         * A PLAN REFUSAL IS STORED AS THE CODE (#569). The provider's English sentence cannot be
         * translated in the browser, and the calendar and the routine row both read this row; the
         * code lets each screen say it in its own language through the #553 sentences.
         */
        const codeIsTheReason =
          code === "provider_model_not_in_plan" ||
          code === ROUTINE_AGENT_UNREACHABLE;
        await routineStore.finishRun(
          routineRunId,
          "failed",
          codeIsTheReason ? code : reason,
          undefined,
          codeIsTheReason ? code : summaryOf(reason),
        );

        /*
         * THE FATIGUE RULE, read after the failure is recorded — the count has to include this
         * firing, or the tenth failure in a row reads as the ninth and the routine keeps going.
         *
         * Its own try/catch, around the read and the switching-off as well as the message: this all
         * happens after `finishRun`, and nothing in it is allowed to throw its way out of a firing
         * whose failure is already on the row.
         */
        emitInternalAutomationEvent({
          id: `routine_failed_${routineId}_${routineRunId}`,
          type: "routine.failed",
          agentId,
          payload: { routineId, routineRunId, ownerUserId, reason },
        });
        try {
          const failures = await routineStore.consecutiveFailures(routineId);
          /*
           * A PLAN REFUSAL IS SAID EVERY TIME, IN THE ORIGIN CONVERSATION (#553). Retrying cannot
           * fix it, so the person has to act; the first-failure-only rule below is for transient
           * failures, not for a model the account can never run. The isolated execution channel is
           * not in the sidebar, which is why the failure of a routine used to be silent where the
           * person actually reads.
           */
          if (failures >= FATIGUE_LIMIT) {
            // A dead integration should not burn model spend for ever. Switched off, and said out
            // loud, because a routine that goes quiet without explaining itself is worse than one
            // that fails.
            await routineStore.setEnabled(ownerUserId, routineId, false);
            await sayIn(channelId, switchedOffSentence(locale));
          } else if (failures === 1 || code === "provider_model_not_in_plan") {
            // Only the first transient failure after a success. A routine that fails every night at
            // three has one line in the channel, not one line a night for a month.
            await sayIn(channelId, failureSentence(reason, code, locale));
          }
          // In between, nothing is said. The run rows carry it, and the routines page reads them.
        } catch (fatigueError) {
          console.error(
            JSON.stringify({
              type: "routine-fatigue-rule-failed",
              routineId,
              routineRunId,
              reason: reasonOf(fatigueError),
            }),
          );
        }
        return;
      }

      /*
       * THE REPLY, WITH THE MODEL WARNING IN FRONT OF IT (#188). The run resolved the Bot's saved
       * model against the person's accounts; when it had to use another, the sentence explains
       * why before the answer the person is about to read. It also becomes the run's summary, so
       * the detail on the Routines page says it without opening the conversation.
       */
      const notice = options.modelNoticeForThread?.(threadId);
      /*
       * A LOOP IS SAID, NOT SILENTLY SUCCESSFUL (#643). The run completed, but it ended because it
       * was repeating the same call and result; the person reads that in the report instead of a
       * summary that reads as if the work had finished. It stays a success for the fatigue rule.
       */
      const loopLine = loop
        ? locale === "pt-BR"
          ? `parou: repetindo ${loop.tool}`
          : `stopped: repeating ${loop.tool}`
        : undefined;
      const said = [loopLine, notice, replyText]
        .filter((part): part is string => !!part)
        .join("\n\n");
      /*
       * The reply, then the outcome. `say` cannot throw, and `finishRun` is finish-once, so neither
       * order can lose the run row — this one is the browser's order: what was said lands in the
       * channel, and then the firing is closed.
       */
      if (context?.pageId && options.onPageRefresh) {
        await options.onPageRefresh({
          pageId: context.pageId,
          ownerUserId,
          agentId,
          routineId,
          replyText,
        });
      }
      await say(said);
      await routineStore.finishRun(
        routineRunId,
        "succeeded",
        undefined,
        undefined,
        summaryOf(said),
      );
    }
  }

  return {
    async run(routineRunId) {
      /*
       * `run` never throws. Every outcome a routine can have — a gone channel, a refused model, a
       * routine deleted underneath the firing — is recorded on the run row above rather than raised
       * at whoever is draining the queue. This backstop is for the ones that are not outcomes at
       * all, a store that cannot be reached being the honest example: said out loud, because the
       * alternative is a firing that vanishes without a line anywhere.
       */
      try {
        await runOnce(routineRunId);
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "routine-run-crashed",
            routineRunId,
            reason: reasonOf(error),
          }),
        );
      }
    },
  };
}
