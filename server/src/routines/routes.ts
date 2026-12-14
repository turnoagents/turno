import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { type AuditStore, recordAuditEvent } from "../audit";
import type { AppVariables } from "../auth/guards";
import type { RoutineRunner } from "./runner";
import {
  type Cadence,
  cadenceOf,
  MINIMUM_INTERVAL_MS,
  ScheduleRefusedError,
} from "./schedule";
import {
  NO_SHARED_CHANNEL,
  RoutineNotFoundError,
  type RoutinePatch,
  RoutineRefusedError,
  type RoutineRunOutcome,
  type RoutineStore,
  type RoutineSummary,
} from "./store";

export type { RoutineStore } from "./store";

/**
 * The routines page: what a person's standing instructions are, a way to set one up, and a switch
 * to stop one.
 *
 * CREATE IS HERE, AND IT IS THE BOT'S OWN PATH. A person who has never met a routine looks for one
 * place to set one up, the way the Scheduled section of other assistants works, so the page offers
 * New routine. It writes through `routineStore.create`, the call `create_routine` makes in
 * `plugins/builtin-routines.ts`: the same instruction and title rules, the same frequency floor and
 * cap, the same audit row, and the same check that the conversation is one the person and the Bot
 * share. The page builds the five cron fields from a picker of common schedules; anything stranger
 * is still a conversation with the Bot. The page's edit changes the words and where it publishes
 * through `update`; the schedule keeps its own route and the Bot stays fixed.
 *
 * THERE IS ALSO NO GET-BY-ID. A routine id is never a page's own state — nothing links to one, and
 * nothing needs to fetch one in isolation — so the list is the read, the same way the channel
 * roster is a list with no companion single-channel screen.
 *
 * Owner-scoped through the store on every route, never by filtering a broader read afterwards:
 * `create`, `listFor`, `update`, `setEnabled` and `remove` all take the caller's id and answer as if
 * a routine that belongs to somebody else does not exist, which is what keeps a wrong id and
 * somebody else's id indistinguishable from outside.
 */
export function createRoutineRoutes(
  routineStore: RoutineStore,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  options: {
    runner?: RoutineRunner;
    auditStore?: AuditStore;
    /**
     * Resolves the Bot's main conversation when the caller names none, and starts one for a
     * routine's own room (#327, #633).
     */
    channels?: Pick<
      import("../channels/routes").ChannelStore,
      "direct" | "create" | "softDelete" | "archive"
    >;
  } = {},
) {
  const routes = new Hono<{ Variables: AppVariables }>();

  /*
   * Run now — the page's Test button. It DOES REAL WORK: the routine's Bot runs its instruction in
   * the routine's channel exactly as a scheduled firing would, through the same runner and headless
   * AG-UI path. A paused routine is refused (paused never runs), and so is a second click while a
   * run is still open.
   */
  if (options.runner) {
    const runner = options.runner;
    routes.post("/:id/run", requireUser, async (context) => {
      const id = context.req.param("id");
      try {
        const { runId } = await routineStore.startManualRun(
          context.var.actor.id,
          id,
        );
        if (options.auditStore)
          await recordAuditEvent(options.auditStore, {
            eventType: "routines.run_requested",
            targetType: "routine",
            targetId: id,
            actorUserId: context.var.actor.id,
            payload: { runId, source: "manual" },
          }).catch(() => undefined);
        void runner.run(runId).catch(() => {});
        return context.json({ accepted: true, runId }, 202);
      } catch (error) {
        return mapStoreError(context, error);
      }
    });
  }

  routes.get("/:id/runs", requireUser, async (context) => {
    try {
      const runs = await routineStore.listRuns(
        context.var.actor.id,
        context.req.param("id"),
      );
      return context.json({
        runs: runs.map((run) => ({
          id: run.id,
          status: run.status ?? "running",
          startedAt: run.startedAt.toISOString(),
          finishedAt: run.finishedAt?.toISOString() ?? null,
          error: run.error,
          summary: run.summary,
          source: run.source,
          /*
           * WHERE THE FIRING'S OWN WORDS ARE (#327, #545). Each run opens an archived conversation
           * of its own; the routine's `channel` is only where the run reports. Without this the
           * page's "Open conversation" opened the destination, which holds none of what the run
           * asked or answered. Null tells the page to fall back to the destination.
           */
          executionChannelId: run.executionChannelId,
        })),
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.get("/", requireUser, async (context) => {
    const [routines, sweptAt] = await Promise.all([
      routineStore.listFor(context.var.actor.id),
      routineStore.lastSweptAt().catch(() => null),
    ]);
    return context.json({
      routines: routines.map(routineDto),
      sweep: sweepDto(sweptAt),
    });
  });

  /*
   * New routine, from the page. The owner is the caller and never a field; the Bot is the one the
   * person picked, and the store accepts it only with a conversation the two of them share, which is
   * also what proves the person may use that Bot. The conversation is required here: the store's
   * fallbacks (the conversation a run was asked in, the only one shared) are for a Bot mid-turn, and
   * their refusals are questions written for the model.
   */
  routes.post("/", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    const text = (key: string): string | undefined => {
      const value = body?.[key];
      return typeof value === "string" && value.trim() !== ""
        ? value.trim()
        : undefined;
    };
    const agentId = text("agentId");
    if (!agentId) {
      return context.json({ error: "Choose a Bot for this routine." }, 400);
    }
    const instruction = text("instruction");
    if (!instruction) {
      return context.json({ error: "Say what the Bot should do." }, 400);
    }
    const cron = text("cron");
    if (!cron) {
      return context.json({ error: "Choose when it runs." }, 400);
    }
    let channelId = text("channelId");
    /*
     * "A NEW CONVERSATION" IS THE SERVER'S, NOT THE FORM'S (#633). The page sends the sentinel and
     * the server makes the room with the routine, so the room is known to be the routine's: deleting
     * the routine archives it instead of leaving an empty subject behind. The old page-side create
     * could not tell this server that the room was disposable, and a refusal left it to the page to
     * undo. Named here, in the same request, with the title the person would have typed.
     */
    let dedicatedChannel = false;
    let createdChannelId: string | null = null;
    if (channelId === "new") {
      if (!options.channels) {
        return context.json(
          { error: "Choose a conversation for it to post in." },
          400,
        );
      }
      const name = Array.from(text("title") ?? instruction)
        .slice(0, 60)
        .join("");
      const channel = await options.channels.create(
        context.var.actor,
        [agentId],
        undefined,
        null,
        name,
        false,
      );
      createdChannelId = channel.id;
      channelId = channel.id;
      dedicatedChannel = true;
    }
    if (!channelId && options.channels) {
      channelId = (await options.channels.direct(context.var.actor, agentId))
        .id;
    }
    if (!channelId) {
      return context.json(
        { error: "Choose a conversation for it to post in." },
        400,
      );
    }
    /*
     * The N-week pair, when the page's picker offers a repeat longer than a week: the form sends the
     * interval and the anchor together, or neither. The store owns the sentences for a half pair, an
     * interval outside 1–52 and an unreadable date, and they already reach the page as a 400; the
     * checks here only keep a value of the wrong TYPE from becoming a `Date` or a number by accident.
     */
    const weeks = body?.everyNWeeks;
    if (weeks !== undefined && weeks !== null && typeof weeks !== "number") {
      return context.json(
        { error: "O intervalo em semanas deve ser de 1 a 52." },
        400,
      );
    }
    const anchor = body?.anchorAt;
    if (anchor !== undefined && anchor !== null && typeof anchor !== "string") {
      return context.json(
        { error: "A âncora da rotina não é uma data válida." },
        400,
      );
    }
    let routineCreated = false;
    try {
      const routine = await routineStore.create({
        ownerUserId: context.var.actor.id,
        agentId,
        instruction,
        title: text("title"),
        cron,
        timezone: text("timezone"),
        channelId,
        ...(dedicatedChannel ? { dedicatedChannel: true } : {}),
        ...(typeof weeks === "number" ? { everyNWeeks: weeks } : {}),
        ...(typeof anchor === "string" ? { anchorAt: new Date(anchor) } : {}),
      });
      routineCreated = true;
      const summary = (await routineStore.listFor(context.var.actor.id)).find(
        (candidate) => candidate.id === routine.id,
      );
      return context.json(
        { routine: summary ? routineDto(summary) : { id: routine.id } },
        201,
      );
    } catch (error) {
      /*
       * A room made for a routine that was then refused goes with the refusal: an empty
       * conversation nobody asked for is not what a bad form should leave in the sidebar. Only when
       * no routine was written — the summary read after a successful create must not take the room
       * away from the routine that now owns it.
       */
      if (createdChannelId && !routineCreated) {
        await options.channels
          ?.softDelete(context.var.actor, createdChannelId)
          .catch(() => undefined);
      }
      // The store lists the shared conversations by id for a model to pick from; a person picks
      // from the form instead.
      if (
        error instanceof RoutineRefusedError &&
        error.message.startsWith(NO_SHARED_CHANNEL)
      ) {
        return context.json(
          {
            error:
              "This Bot isn't in that conversation. Choose another one, or a new conversation.",
          },
          400,
        );
      }
      return mapStoreError(context, error);
    }
  });

  /*
   * Edit the words and where it publishes. The Bot and the schedule stay where they are: the schedule
   * has its own route, and changing the Bot would leave past runs under another one.
   *
   * SAME OWNER AND CONVERSATION RULES AS THE POST. The store's update loads the routine by owner;
   * the channel is resolved by the same rule (the person and the Bot share it). The sentinel "new"
   * mirrors the POST: the server creates the room and marks the routine as its owner, so deleting the
   * routine can archive it. Switching away from a dedicated room archives the old one.
   */
  routes.put("/:id", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    const has = (key: string) => body !== null && Object.hasOwn(body, key);
    if (
      body === null ||
      typeof body !== "object" ||
      (!has("instruction") && !has("title") && !has("channelId"))
    ) {
      return context.json({ error: "Say what to change." }, 400);
    }
    const id = context.req.param("id");
    if (!id.trim()) {
      return context.json({ error: "A routine id is required." }, 400);
    }

    const instruction = body.instruction;
    if (has("instruction") && typeof instruction !== "string") {
      return context.json({ error: "Say what the Bot should do." }, 400);
    }
    const titleValue = body.title;
    if (has("title") && titleValue !== null && typeof titleValue !== "string") {
      return context.json({ error: "The name must be text." }, 400);
    }
    const channelValue = body.channelId;
    if (
      has("channelId") &&
      (typeof channelValue !== "string" || channelValue.trim() === "")
    ) {
      return context.json(
        { error: "Choose a conversation for it to post in." },
        400,
      );
    }

    const current = (await routineStore.listFor(context.var.actor.id)).find(
      (candidate) => candidate.id === id,
    );
    if (!current) return mapStoreError(context, new RoutineNotFoundError());

    const patch: RoutinePatch = {};
    if (has("instruction")) patch.instruction = instruction as string;
    if (has("title"))
      patch.title = typeof titleValue === "string" ? titleValue : "";

    let createdChannelId: string | null = null;
    let archivedChannelId: string | null = null;
    if (has("channelId")) {
      const wanted = (channelValue as string).trim();
      if (wanted === "new") {
        if (!options.channels) {
          return context.json(
            { error: "Choose a conversation for it to post in." },
            400,
          );
        }
        const name = Array.from(
          typeof titleValue === "string" && titleValue.trim() !== ""
            ? titleValue
            : (current.title ?? current.instruction),
        )
          .slice(0, 60)
          .join("");
        const channel = await options.channels.create(
          context.var.actor,
          [current.agentId],
          undefined,
          null,
          name,
          false,
        );
        createdChannelId = channel.id;
        patch.channelId = channel.id;
        patch.dedicatedChannel = true;
      } else {
        patch.channelId = wanted;
        patch.dedicatedChannel =
          wanted === current.channelId && current.dedicatedChannel === true;
      }
      if (
        current.dedicatedChannel === true &&
        current.channelId !== patch.channelId
      )
        archivedChannelId = current.channelId;
    }

    try {
      await routineStore.update(context.var.actor.id, id, patch);
      if (archivedChannelId) {
        await options.channels
          ?.archive(context.var.actor, archivedChannelId)
          .catch(() => undefined);
      }
      const summary = (await routineStore.listFor(context.var.actor.id)).find(
        (candidate) => candidate.id === id,
      );
      if (!summary) return context.json({ error: "Routine not found." }, 404);
      return context.json({ routine: routineDto(summary) });
    } catch (error) {
      if (createdChannelId) {
        await options.channels
          ?.softDelete(context.var.actor, createdChannelId)
          .catch(() => undefined);
      }
      return mapStoreError(context, error);
    }
  });

  routes.put("/:id/enabled", requireUser, async (context) => {
    const body = await context.req.json().catch(() => null);
    const enabled = (body as { enabled?: unknown } | null)?.enabled;
    if (typeof enabled !== "boolean") {
      return context.json({ error: "enabled must be true or false." }, 400);
    }
    // An empty id would reach the store and answer 500 on some backends instead of a 400 for a
    // malformed call. Owner-scoping stays in the store; shape is checked here.
    const id = context.req.param("id");
    if (!id.trim()) {
      return context.json({ error: "A routine id is required." }, 400);
    }

    try {
      await routineStore.setEnabled(context.var.actor.id, id, enabled);
      return context.json({ enabled });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  /*
   * The schedule control on an open row. One field through the store's own `update`, so the floor,
   * the next firing and the owner check are the ones every other write uses. Only a plain cron: the
   * N-week cycle keeps its anchor and is changed in conversation.
   */
  routes.put("/:id/schedule", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      cron?: unknown;
    } | null;
    const cron = typeof body?.cron === "string" ? body.cron.trim() : "";
    if (!cron) return context.json({ error: "Choose when it runs." }, 400);
    const id = context.req.param("id");
    if (!id.trim()) {
      return context.json({ error: "A routine id is required." }, 400);
    }
    try {
      await routineStore.update(context.var.actor.id, id, {
        cron,
        everyNWeeks: null,
        anchorAt: null,
      });
      const summary = (await routineStore.listFor(context.var.actor.id)).find(
        (candidate) => candidate.id === id,
      );
      if (!summary) return context.json({ error: "Routine not found." }, 404);
      return context.json({ routine: routineDto(summary) });
    } catch (error) {
      if (error instanceof ScheduleRefusedError)
        return context.json({ error: error.message }, 400);
      return mapStoreError(context, error);
    }
  });

  routes.delete("/:id", requireUser, async (context) => {
    const id = context.req.param("id");
    if (!id.trim()) {
      return context.json({ error: "A routine id is required." }, 400);
    }
    try {
      await routineStore.remove(context.var.actor.id, id);
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  return routes;
}

/**
 * One row of the routines page.
 *
 * THE DTO CARRIES THE WORDS, NOT THE CRON. The client never parses a schedule, so words-from-cron is
 * computed once, server-side, by the same library that decides when a routine actually fires — there
 * is no second implementation of cron-to-English anywhere to drift out of step with it. `schedule` is
 * opaque display text, never a value to parse: prose for the shapes `describeCron` recognizes, and
 * the raw five-field expression for everything stranger than that. `nextRunAt` is the one place a
 * time is computed, and it is computed the same way, by `nextOccurrence`.
 */
type RoutineDto = {
  id: string;
  /** Which Bot carries it out, so a Bot's own screen can show only its routines. */
  agentId: string;
  schedule: string;
  /** The expression behind `schedule`, shown under the page's schedule control. Display only. */
  cron: string;
  /** What the page's schedule control can edit this as, or null for a shape it leaves to the Bot. */
  cadence: Cadence | null;
  timezone: string;
  instruction: string;
  /** What the person called it, or null: the page then names it by its schedule. */
  title: string | null;
  /**
   * Where it posts. `title` is the conversation as the sidebar titles it, which is what a person
   * recognises it by; `name` is only its Bots' names, the same for every conversation with them.
   */
  channel: {
    id: string;
    name: string | null;
    title: string | null;
    gone: boolean;
  };
  /**
   * True when the routine's own creation made the target conversation and it is that routine's
   * room. A stored fact, never inferred from the title.
   */
  dedicatedChannel: boolean;
  firesOnce: boolean;
  enabled: boolean;
  nextRunAt: string | null;
  lastRun: {
    status: RoutineRunOutcome | null;
    at: string | null;
    summary: string | null;
  } | null;
  /** The last firings, newest first, for each row's strip. `status: null` is one still open. */
  recentRuns: {
    status: RoutineRunOutcome | null;
    startedAt: string;
    finishedAt: string | null;
    summary: string | null;
  }[];
};

export const SWEEP_SILENCE_MS = MINIMUM_INTERVAL_MS;

type SweepDto = {
  lastSweptAt: string | null;
  working: boolean;
};

function sweepDto(sweptAt: Date | null, now = new Date()): SweepDto {
  return {
    lastSweptAt: sweptAt?.toISOString() ?? null,
    working:
      sweptAt !== null && now.getTime() - sweptAt.getTime() <= SWEEP_SILENCE_MS,
  };
}

function routineDto(routine: RoutineSummary): RoutineDto {
  return {
    id: routine.id,
    agentId: routine.agentId,
    schedule: routine.schedule,
    cron: routine.cron,
    cadence: routine.firesOnce
      ? null
      : cadenceOf(routine.cron, routine.everyNWeeks),
    timezone: routine.timezone,
    instruction: routine.instruction,
    title: routine.title,
    channel: {
      id: routine.channelId,
      name: routine.channelName,
      title: routine.channelTitle,
      gone: routine.channelDeleted,
    },
    dedicatedChannel: routine.dedicatedChannel,
    firesOnce: routine.firesOnce,
    enabled: routine.enabled,
    nextRunAt: routine.nextRunAt?.toISOString() ?? null,
    lastRun: routine.lastRun
      ? {
          status: routine.lastRun.status,
          at: routine.lastRun.finishedAt?.toISOString() ?? null,
          summary: routine.lastRun.summary,
        }
      : null,
    recentRuns: routine.recentRuns.map((run) => ({
      status: run.status,
      startedAt: run.startedAt.toISOString(),
      finishedAt: run.finishedAt?.toISOString() ?? null,
      summary: run.summary,
    })),
  };
}

function mapStoreError(context: Context, error: unknown): Response {
  // The store's own sentence, verbatim: it already reads the same whether the id belongs to nobody
  // or to somebody else, which is what keeps ownership unprobeable from out here.
  if (error instanceof RoutineNotFoundError) {
    return context.json({ error: error.message }, 404);
  }
  if (error instanceof RoutineRefusedError) {
    return context.json({ error: error.message }, 400);
  }
  throw error;
}
