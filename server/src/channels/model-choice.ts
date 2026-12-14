/**
 * The model and thinking effort a person picked for one conversation, kept on the server and read
 * when a run starts.
 *
 * WHY THE SERVER HOLDS IT. A run is the server's own decision about which model to pay for, so the
 * browser never names the model on the run itself: it saves a pick here, through a route that checks
 * the switch, the conversation and the catalogue, and every later run of that conversation reads it
 * back by its thread. A pick therefore follows the person to another browser, applies to runs the
 * browser does not start, and cannot be forged on the wire.
 *
 * Per person, on the row that already maps a person and a conversation to their thread
 * (`intelligence_channel_mappings`), so a run finds its pick by the thread it is answering in.
 *
 * What may be picked is the catalogue's to say: every model the credential lists for one person on
 * their own machine, the models an admin allowed in a team (`model-catalogue.ts`). A saved pick the
 * catalogue no longer offers (an admin withdrew it, the provider retired it, the deployment moved to
 * another provider) is not used: the run takes the default, which is also what the picker then
 * shows, and the pick is kept for when it is offered again. An effort is only ever sent to a model
 * that takes it.
 */
import {
  accountSwitchNotice,
  type ModelFallbackLocale,
} from "@openbot/shared/model-fallback";
import { and, eq } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type {
  QuotaWindowPaceInput,
  RoutableAccountCandidate,
} from "../../../shared/model-accounts-rotation";
import type { FallbackCandidate, RunFallback } from "../agents/fallback-chain";
import { selectAccountForTurn } from "../agents/reserve-lifecycle";
import type { AppVariables } from "../auth/guards";
import type { RuntimeModel } from "../copilot";
import type { Database } from "../db/client";
import { intelligenceChannelMappings } from "../db/schema";
import { markAccountOutOfCredit } from "../model-accounts/account-cooldown";
import { isAgentOnlyProvider } from "../model-accounts/catalogue-for-actor";
import { sameModelFamily } from "../model-accounts/model-identity";
import type { ModelCatalogueReader, RunChoice } from "../model-catalogue";

export class ModelChoiceError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409,
  ) {
    super(message);
    this.name = "ModelChoiceError";
  }
}

/** One person's pick for one conversation, as the routes answer it. Null: the default. */
/** A model an agent offered after a refusal, waiting for the person's answer in this conversation. */
export type PendingFallback = {
  provider: string;
  model: string;
  accountId: string | null;
  /** The effort the offered model will think at once accepted. Absent: its own default. */
  effort?: string | null;
  reason: string;
  offeredAt: string;
};

export type ConversationModel = {
  model: string | null;
  effort: string | null;
  /**
   * The account whose credential the next run should spend, when the model is one two accounts both
   * serve (`SCRUM` 15/11, #104). Null for the default and for a model only one account serves, which
   * is the common case: the model id alone finds the account then.
   */
  accountId?: string | null;
  pendingFallback?: PendingFallback;
};

type Saved = {
  provider: string;
  model?: string | null;
  effort?: string | null;
  accountId?: string | null;
  modelProvider?: string | null;
  pendingFallback?: PendingFallback | null;
} | null;

/**
 * The reset instant of a quota window that is already spent, or null when none is.
 *
 * A provider can leave an account `status: "ok"` and with no `pausedUntil` while its own quota
 * snapshot says 100% until a future reset; selecting it would burn the turn on an account known to
 * refuse. This is the same rule the accounts screen reads, applied before a rotation picks one.
 */
export function quotaLimitReset(
  snapshot: unknown,
  nowMs: number,
): number | null {
  if (!snapshot || typeof snapshot !== "object") return null;
  const windows = (snapshot as { windows?: unknown }).windows;
  if (!Array.isArray(windows)) return null;
  for (const window of windows) {
    if (!window || typeof window !== "object") continue;
    const used = (window as { usedPercent?: unknown }).usedPercent;
    const resetAt = (window as { resetAt?: unknown }).resetAt;
    const at = typeof resetAt === "string" ? Date.parse(resetAt) : Number.NaN;
    if (
      typeof used === "number" &&
      used >= 100 &&
      Number.isFinite(at) &&
      at > nowMs
    )
      return at;
  }
  return null;
}

export function createModelChoices(deps: {
  database: Database;
  model: RuntimeModel;
  catalogue: ModelCatalogueReader;
  /**
   * The actor's catalogue when connected accounts add models. Absent, the installation's serves
   * everybody, which is the behavior without accounts.
   */
  forActor?: (actorId: string) => ModelCatalogueReader;
  /**
   * The accounts a billing refusal may move to (#558). Absent, the agent's own fallback list is
   * the only switch; present, it is used when that list names no candidates.
   */
  billingFallbacks?: (
    actorId: string,
    choice: RunChoice,
  ) => Promise<FallbackCandidate[]>;
  /** The language of a notice the server writes for a headless run (#553). */
  locale?: ModelFallbackLocale;
  /** Injected so a test can flip it; the deployment reads the admin switch. */
  enabled?: () => boolean;
  /** Forget a reserve whose reset has passed or whose account cannot answer (#609). */
  clearReserve?: (agentId: string) => Promise<void>;
  /** Injected clock for the reserve window (a fake one in tests). */
  now?: () => number;
  /**
   * Whether a reserve account may be used now: not at its quota limit and not paused. Absent keeps
   * every listed account, the behavior before #609.
   */
  reserveUsable?: (
    actorId: string,
    accountId: string,
    nowMs: number,
  ) => Promise<boolean>;
  /**
   * Per-account routing metadata (`enabled`, `status`, `priority`, quota `windows`) used by
   * `selectAccountForTurn` when `fallback.rotation === "pace"` or filtering disabled accounts (#715).
   */
  accountRoutingInfo?: (
    actorId: string,
    accountId: string,
  ) => Promise<{
    enabled: boolean;
    status: RoutableAccountCandidate["status"];
    label?: string;
    priority?: number;
    windows?: readonly QuotaWindowPaceInput[];
  } | null>;
  /**
   * The agent's own model, read on each run. Between the person's pick for the conversation and the
   * default, so the order a run uses is: conversation, agent, person's default, installation's.
   */
  agentModel?: (agentId: string) => Promise<{
    model: {
      provider: string;
      model: string;
      accountId?: string | null;
      effort?: string | null;
    } | null;
    /** The agent's fallback list in run form, or null when it has none. */
    fallback: RunFallback | null;
    /** Rotation mode (`"none"` / `"pace"`), from `agent_model_settings.fallback.rotation` (#715). */
    rotation?: "none" | "pace";
    /** The reserve account this agent is held on until its reset (#609), when one is active. */
    reserve?: {
      provider: string;
      model: string;
      accountId: string | null;
      effort?: string | null;
      until: string;
      reason: string;
      message?: string;
      window?: string | null;
    } | null;
  } | null>;
}) {
  const { database, model, catalogue } = deps;
  const locale = deps.locale ?? "pt-BR";
  const now = deps.now ?? Date.now;
  const catalogueFor = (actorId: string) =>
    deps.forActor?.(actorId) ?? catalogue;
  /*
   * Always, now that what may be picked is the catalogue's to say: everything for one person on
   * their own machine, what an admin allowed in a team. A pick of anything else is refused below.
   */
  const enabled = deps.enabled ?? (() => true);
  /*
   * The substitution a run has to tell the person about (#188), by thread. A headless turn knows
   * only its thread, and the warning must land before the reply it explains; the runner reads this
   * once the turn is over and prefixes it to what the Bot said. A later run on the same thread
   * clears the entry at its start, so an old warning never rides on a healthy answer.
   */
  const notices = new Map<string, string>();

  /** The saved pick, when it was made under this deployment's provider and picking is on. */
  const applicable = (saved: Saved | undefined) =>
    enabled() && saved && saved.provider === model.provider ? saved : null;

  /** What the pick means today: a model still offered, and an effort that model still takes. */
  async function shown(
    actorId: string,
    saved: Saved | undefined,
  ): Promise<ConversationModel> {
    const pick = applicable(saved);
    if (!pick) return { model: null, effort: null };
    const current = catalogueFor(actorId);
    /*
     * The catalogue matches a pick by the MODEL's provider (`modelProvider`), not by this
     * deployment's (`provider`, which only says the pick was made here). Passing the deployment's
     * made every account-backed model from another vendor — a CommandCode DeepSeek — miss and
     * read back as "no pick" (#230, Sentinel 17/11).
     */
    const choice = await current.choose({
      ...pick,
      provider: pick.modelProvider ?? undefined,
    });
    const read = await current.read();
    /*
     * WHICH ACCOUNT, ONLY WHERE IT DECIDES (`SCRUM` 15/11, #104). Two accounts can list one model,
     * and the id alone then shows the first of them after a reload. The account is reported back
     * only when the catalogue has that same id more than once; one account needs no saying.
     */
    const sameModel = read.models.filter((model) => model.id === choice.model);
    const accountId =
      pick.accountId && sameModel.length > 1 ? pick.accountId : null;
    return {
      model:
        pick.model &&
        choice.model === pick.model &&
        choice.model !== read.default
          ? choice.model
          : null,
      effort: choice.effort ?? null,
      ...(accountId ? { accountId } : {}),
    };
  }

  /** The saved pick without its pending offer; nothing left is a null row, as an unpicked conversation has. */
  function withoutPending(saved: NonNullable<Saved>): Saved {
    const { pendingFallback: _pending, ...rest } = saved;
    return rest.model || rest.effort ? rest : null;
  }
  async function writeSaved(
    actorId: string,
    threadId: string,
    next: Saved,
  ): Promise<void> {
    await database
      .update(intelligenceChannelMappings)
      .set({ modelSelection: next, updatedAt: new Date() })
      .where(
        and(
          eq(intelligenceChannelMappings.userId, actorId),
          eq(intelligenceChannelMappings.threadId, threadId),
        ),
      );
  }
  async function pendingRow(actorId: string, channelId: string) {
    const [row] = await database
      .select({
        threadId: intelligenceChannelMappings.threadId,
        saved: intelligenceChannelMappings.modelSelection,
      })
      .from(intelligenceChannelMappings)
      .where(
        and(
          eq(intelligenceChannelMappings.userId, actorId),
          eq(intelligenceChannelMappings.channelId, channelId),
        ),
      )
      .limit(1);
    if (!row)
      throw new ModelChoiceError("Couldn't find that conversation.", 404);
    return row;
  }
  /**
   * The offer a refused run leaves in its conversation. Written by the run's plan, bound to the person and
   * the thread, so the answer comes back to the conversation it was made in.
   */
  async function offerFallback(
    actorId: string,
    threadId: string,
    candidate: FallbackCandidate,
    reason: string,
  ): Promise<void> {
    const [row] = await database
      .select({ saved: intelligenceChannelMappings.modelSelection })
      .from(intelligenceChannelMappings)
      .where(
        and(
          eq(intelligenceChannelMappings.userId, actorId),
          eq(intelligenceChannelMappings.threadId, threadId),
        ),
      )
      .limit(1);
    if (!row) return;
    await writeSaved(actorId, threadId, {
      ...(row.saved ?? { provider: model.provider }),
      pendingFallback: {
        provider: candidate.provider,
        model: candidate.model,
        accountId: candidate.accountId ?? null,
        effort: candidate.effort ?? null,
        reason,
        offeredAt: new Date().toISOString(),
      },
    });
  }

  return {
    /**
     * What one person's conversation runs on, as they picked it: their model and effort when they
     * can be used, null for each that falls back to the default. Null too while picking is off.
     */
    async read(actorId: string, channelId: string): Promise<ConversationModel> {
      const [row] = await database
        .select({ saved: intelligenceChannelMappings.modelSelection })
        .from(intelligenceChannelMappings)
        .where(
          and(
            eq(intelligenceChannelMappings.userId, actorId),
            eq(intelligenceChannelMappings.channelId, channelId),
          ),
        )
        .limit(1);
      if (!row)
        throw new ModelChoiceError("Couldn't find that conversation.", 404);
      const current = await shown(actorId, row.saved);
      const pending = row.saved?.pendingFallback;
      return pending ? { ...current, pendingFallback: pending } : current;
    },

    /**
     * Save a pick, or forget it with nulls. Refused while picking is off, for a model not offered,
     * and for an effort the model does not take.
     */
    async save(
      actorId: string,
      channelId: string,
      picked: ConversationModel,
    ): Promise<ConversationModel> {
      if (!enabled())
        throw new ModelChoiceError(
          "Choosing a model is turned off. Ask an admin to turn it on.",
          403,
        );
      const catalogue = catalogueFor(actorId);
      const current = await catalogue.read();
      const nextModel =
        picked.model === null || picked.model === current.default
          ? null
          : picked.model;
      if (nextModel !== null && !(await catalogue.allows(nextModel)))
        throw new ModelChoiceError(
          "That model isn't available. Pick another one.",
          400,
        );
      /*
       * A CLAUDE PLAN RUNS A WHOLE BOT (#365). Its models are listed so the picker can offer them,
       * but a conversation's run goes through a proxy route the plan does not have: the screen
       * saves that pick on the Bot. A conversation pick that only a plan serves is refused here, so
       * a stale or hand-made request never leaves the conversation on a model it cannot reach.
       */
      if (nextModel !== null) {
        const offering = current.models.filter(
          (model) =>
            model.id === nextModel &&
            (!picked.accountId || model.account?.id === picked.accountId),
        );
        if (
          offering.length > 0 &&
          offering.every((model) => isAgentOnlyProvider(model.provider))
        )
          throw new ModelChoiceError(
            `${
              offering[0]?.provider === "antigravity-plan"
                ? "An Antigravity plan"
                : "A Claude plan"
            } runs the whole agent. Choose it on the agent, not on one conversation.`,
            400,
          );
      }
      const efforts = await catalogue.effortsFor(nextModel ?? current.default);
      if (picked.effort !== null && !efforts.includes(picked.effort))
        throw new ModelChoiceError(
          "That model can't think at that level. Pick another one.",
          400,
        );
      /*
       * THE ACCOUNT THE PICK NAMES, WHEN IT NAMES ONE (`SCRUM` 15/11, #104). A model two accounts
       * both serve is the same id twice, so the id alone cannot say whose credential to spend: the
       * picker sends the account it was listed under and it is stored with the model. A server that
       * cannot resolve it at run time falls back the way it already does for a stale pick.
       */
      const accountId =
        picked.accountId &&
        current.models.some(
          (model) =>
            model.id === (nextModel ?? current.default) &&
            model.account?.id === picked.accountId,
        )
          ? picked.accountId
          : null;
      const next: ConversationModel = {
        model: nextModel,
        effort: picked.effort,
        ...(accountId ? { accountId } : {}),
      };
      /*
       * WHOSE MODEL IT IS, SAVED WITH THE PICK. The run asks the catalogue with `modelProvider`
       * (`choose` below); without it a model from an account of another vendor never matched and
       * the run went out on the deployment default (#230). The entry is the one the pick names:
       * the account when it names one, else the first listing of the id.
       */
      const listed =
        nextModel === null
          ? undefined
          : current.models.find(
              (entry) =>
                entry.id === nextModel &&
                (!accountId || entry.account?.id === accountId),
            );
      const modelProvider = listed?.provider ?? null;
      const updated = await database
        .update(intelligenceChannelMappings)
        .set({
          modelSelection:
            next.model === null && next.effort === null && !next.accountId
              ? null
              : {
                  provider: model.provider,
                  ...next,
                  ...(modelProvider ? { modelProvider } : {}),
                },
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(intelligenceChannelMappings.userId, actorId),
            eq(intelligenceChannelMappings.channelId, channelId),
          ),
        )
        .returning({ channelId: intelligenceChannelMappings.channelId });
      if (updated.length === 0)
        throw new ModelChoiceError("Couldn't find that conversation.", 404);
      return next;
    },

    /**
     * The model and effort a run in this thread uses: the person's pick when it can be used,
     * otherwise the default, which is the middle of the provider's current line. Bound to the
     * person running it: the thread is theirs, so another person's pick is never read.
     */
    /**
     * Accepting the offer makes the offered model this conversation's pick. The retry is the person's to send:
     * the conversation's next run runs the new pick.
     */
    async acceptOffer(
      actorId: string,
      channelId: string,
    ): Promise<ConversationModel> {
      const row = await pendingRow(actorId, channelId);
      const pending = row.saved?.pendingFallback;
      if (!pending)
        throw new ModelChoiceError(
          "There is no pending model offer for this conversation.",
          409,
        );
      const current = catalogueFor(actorId);
      const catalogue = await current.read();
      const offered = catalogue.models.find(
        (entry) =>
          entry.id === pending.model &&
          (entry.provider ?? catalogue.provider) === pending.provider &&
          (entry.account?.id ?? null) === pending.accountId,
      );
      if (!offered)
        throw new ModelChoiceError(
          "That model isn't available. Pick another one.",
          400,
        );
      /*
       * The offer carries the effort its panel entry named. A model that no longer takes it is
       * refused rather than silently run at another level, as a saved pick is at run time.
       */
      const effort = pending.effort ?? null;
      if (effort !== null && !offered.efforts?.includes(effort))
        throw new ModelChoiceError(
          "That model can't think at that level. Pick another one.",
          400,
        );
      await writeSaved(actorId, row.threadId, {
        provider: model.provider,
        model: pending.model,
        effort,
        accountId: pending.accountId,
        modelProvider: pending.provider,
      });
      return { model: pending.model, effort };
    },
    /** Declining, or sending nothing, forgets the offer; the conversation keeps the pick it had. */
    async declineOffer(
      actorId: string,
      channelId: string,
    ): Promise<ConversationModel> {
      const row = await pendingRow(actorId, channelId);
      if (!row.saved?.pendingFallback) return shown(actorId, row.saved);
      const cleared = withoutPending(row.saved);
      await writeSaved(actorId, row.threadId, cleared);
      return shown(actorId, cleared);
    },
    async forRun(
      actorId: string,
      threadId: string,
      /**
       * A run nobody is watching (`runModeOf`): with no effort picked, it thinks at `high` where the
       * model takes it, since early stops are more frequent at `low` and `medium`.
       */
      options: {
        unattended?: boolean;
        agentId?: string;
        candidate?: FallbackCandidate;
      } = {},
    ): Promise<RunChoice & { fallback?: RunFallback }> {
      // A notice belongs to the run that made it; this one has not spoken yet. A fallback
      // attempt is still the same run: deleting here would erase the account notice the switch
      // just left (#553), before the headless runner can read it.
      if (!options.candidate) notices.delete(threadId);
      const [row] = enabled()
        ? await database
            .select({ saved: intelligenceChannelMappings.modelSelection })
            .from(intelligenceChannelMappings)
            .where(
              and(
                eq(intelligenceChannelMappings.userId, actorId),
                eq(intelligenceChannelMappings.threadId, threadId),
              ),
            )
            .limit(1)
        : [];
      // A new message ends a pending offer: the run that starts now is the person's next move.
      if (row?.saved?.pendingFallback)
        await writeSaved(actorId, threadId, withoutPending(row.saved));
      if (options.candidate) {
        const candidate = options.candidate;
        const current = catalogueFor(actorId);
        const listing = await current.read();
        /*
         * #621: the candidate may carry the id as the refused account spelled it
         * (`deepseek/deepseek-v4.1-flash`) while the target account lists the same model bare
         * (`deepseek-v4.1-flash`). Match the family, never a different model, and choose the id
         * the target catalogue actually holds.
         */
        const serves = (entry: (typeof listing.models)[number]) =>
          sameModelFamily(entry.id, candidate.model) &&
          (entry.provider ?? listing.provider) === candidate.provider &&
          (!candidate.effort || entry.efforts?.includes(candidate.effort));
        const answers = (entry: (typeof listing.models)[number]) =>
          entry.notInPlan !== true &&
          (entry.accountStatus === undefined || entry.accountStatus === "ok");
        // A reserve saved without an account (imported agents, #441) means "whichever account of
        // this provider serves it"; one that names an account still has to find that account.
        const offered =
          listing.models.find(
            (entry) =>
              serves(entry) &&
              (entry.account?.id ?? null) === candidate.accountId,
          ) ??
          (candidate.accountId === null
            ? listing.models.find((entry) => serves(entry) && answers(entry))
            : undefined);
        if (
          !offered ||
          offered.notInPlan === true ||
          (offered.accountStatus !== undefined &&
            offered.accountStatus !== "ok")
        ) {
          console.error(
            JSON.stringify({
              type: "model-fallback-candidate-missing",
              accountId: candidate.accountId,
              model: candidate.model,
              provider: candidate.provider,
              offered: Boolean(offered),
            }),
          );
          throw new ModelChoiceError(
            "That fallback is no longer available.",
            400,
          );
        }
        const choice = await current.choose({
          model: offered.id,
          provider: offered.provider ?? candidate.provider,
          accountId: candidate.accountId ?? offered.account?.id ?? null,
          effort: candidate.effort,
        });
        if (
          candidate.accountId &&
          choice.route?.accountId !== candidate.accountId
        ) {
          console.error(
            JSON.stringify({
              type: "model-fallback-account-missing",
              accountId: candidate.accountId,
              chosenAccountId: choice.route?.accountId ?? null,
            }),
          );
          throw new ModelChoiceError(
            "That fallback account is no longer available.",
            400,
          );
        }
        return choice;
      }
      const atLeast = options.unattended ? "high" : undefined;
      const agent =
        enabled() && options.agentId && deps.agentModel
          ? await deps.agentModel(options.agentId)
          : null;
      // The agent's fallback list travels with the choice, whichever layer the primary came from: the
      // run reads it when the primary is refused. Absent or empty, the choice is returned as it was.
      const withFallback = async (
        choice: RunChoice,
      ): Promise<RunChoice & { fallback?: RunFallback }> => {
        const held = agent?.reserve;
        const notHeld = (candidate: FallbackCandidate) =>
          !(
            held &&
            candidate.model === held.model &&
            candidate.accountId === held.accountId
          ) &&
          !(
            agent?.model &&
            candidate.model === agent.model.model &&
            (candidate.accountId ?? null) === (agent.model.accountId ?? null)
          );
        /*
         * A BILLING REFUSAL MOVES ACCOUNTS, NOT MODELS IT CANNOT SERVE (#558). The candidates are
         * the other accounts that list this model, then the paid default of the first account with
         * balance; only a 402 may take them, so a plan refusal keeps its own remedy.
         */
        const listing = await catalogueFor(actorId).read();
        /*
         * A reserve in the owner's order is only usable if its account can answer now. The pool's
         * own status (`accountStatus`) catches paused/reconnect/refused accounts, and
         * `reserveUsable` catches a quota snapshot at 100% that the pool still calls "ok" (#609).
         * The order is the owner's: this filters, it never sorts.
         */
        const usable = async (
          candidates: readonly FallbackCandidate[],
        ): Promise<FallbackCandidate[]> => {
          const kept: FallbackCandidate[] = [];
          for (const candidate of candidates) {
            const offered = candidate.accountId
              ? listing.models.find(
                  (entry) =>
                    entry.account?.id === candidate.accountId &&
                    sameModelFamily(entry.id, candidate.model) &&
                    (entry.provider ?? listing.provider) === candidate.provider,
                )
              : undefined;
            if (
              offered &&
              (offered.notInPlan === true ||
                (offered.accountStatus !== undefined &&
                  offered.accountStatus !== "ok"))
            )
              continue;
            if (candidate.accountId && deps.accountRoutingInfo) {
              const info = await deps
                .accountRoutingInfo(actorId, candidate.accountId)
                .catch(() => null);
              if (info && (info.enabled === false || info.status !== "ok"))
                continue;
            }
            if (
              candidate.accountId &&
              deps.reserveUsable &&
              !(await deps
                .reserveUsable(actorId, candidate.accountId, now())
                .catch(() => true))
            )
              continue;
            kept.push(candidate);
          }
          return kept;
        };
        const candidates = await usable(
          (deps.billingFallbacks
            ? await deps.billingFallbacks(actorId, choice).catch(() => [])
            : []
          ).filter(notHeld),
        );
        /*
         * #621: the account that just refused for lack of credit is benched for a few minutes,
         * even before Hermes writes `exhausted` to the pool. Without this the handoff's next run,
         * a minute later, read the old status and tried the same spent account again.
         */
        const failed = (
          candidate: FallbackCandidate | null,
          reason: string,
        ) => {
          if (reason !== "provider_out_of_credit") return;
          const accountId = candidate?.accountId ?? choice.route?.accountId;
          if (accountId) markAccountOutOfCredit(accountId);
        };
        const accountFallback: RunFallback | undefined =
          candidates.length > 0
            ? {
                policy: "automatic",
                /*
                 * A plan refusal is about the model, so the account failover answers it by running
                 * the same model on another account, then that account's paid default (#553). The
                 * agent's own list still does not switch on it (#381 R03).
                 */
                onlyFor: [
                  "provider_out_of_credit",
                  "provider_model_not_in_plan",
                ],
                candidates,
                failed,
                /*
                 * The headless runner reads this sentence after the turn: a routine and a handoff
                 * have no browser to draw the switch event, and a silent change of account is the
                 * same problem there as in the conversation (#553).
                 */
                notify: (candidate, reason) => {
                  if (
                    reason !== "provider_out_of_credit" &&
                    reason !== "provider_model_not_in_plan"
                  )
                    return;
                  notices.set(
                    threadId,
                    accountSwitchNotice(
                      {
                        model: candidate.label ?? candidate.model,
                        account: candidate.accountLabel ?? null,
                      },
                      locale,
                    ),
                  );
                },
              }
            : undefined;
        if (agent?.fallback && agent.fallback.candidates.length > 0) {
          const kept = await usable(agent.fallback.candidates.filter(notHeld));
          if (kept.length > 0)
            return {
              ...choice,
              fallback: {
                ...agent.fallback,
                failed,
                candidates: kept,
                offer: (candidate, reason) =>
                  offerFallback(actorId, threadId, candidate, reason),
                ...(accountFallback ? { planRefusal: accountFallback } : {}),
              },
            };
        }
        return accountFallback
          ? { ...choice, fallback: accountFallback }
          : choice;
      };
      /*
       * A RESERVE HOLDS UNTIL THE BLOCKED WINDOW RESETS (#609). The next runs start on the reserve
       * account and never try the own one again; at the reset the marker is forgotten and the own
       * account is used normally. A reserve whose account is no longer offered is dropped here.
       */
      const reserve = agent?.reserve;
      if (reserve && options.agentId) {
        const nowMs = now();
        const until = Date.parse(reserve.until);
        const listing = await catalogueFor(actorId).read();
        const offered = reserve.accountId
          ? listing.models.find(
              (entry) =>
                entry.account?.id === reserve.accountId &&
                sameModelFamily(entry.id, reserve.model) &&
                (entry.provider ?? listing.provider) === reserve.provider,
            )
          : undefined;
        const catalogueUsable =
          !offered ||
          (offered.notInPlan !== true &&
            (offered.accountStatus === undefined ||
              offered.accountStatus === "ok"));
        const quotaUsable =
          !reserve.accountId || !deps.reserveUsable
            ? true
            : await deps
                .reserveUsable(actorId, reserve.accountId, nowMs)
                .catch(() => true);
        if (
          Number.isFinite(until) &&
          until > nowMs &&
          catalogueUsable &&
          quotaUsable
        ) {
          const choice = await catalogueFor(actorId)
            .choose(
              {
                model: reserve.model,
                provider: reserve.provider,
                accountId: reserve.accountId,
                effort: reserve.effort ?? null,
              },
              atLeast,
              { requireRunnable: true },
            )
            .catch(() => null);
          if (
            choice?.model === reserve.model &&
            (reserve.accountId === null ||
              choice.route?.accountId === reserve.accountId)
          )
            return withFallback(choice);
        }
        await deps.clearReserve?.(options.agentId).catch(() => undefined);
      }
      /*
       * Every run resolves through the same catalogue rule: a saved model the plan refused is put
       * aside for one a connected account serves (#188), and the warning is kept for the runner.
       */
      const remember = async (choice: RunChoice) => {
        if (choice.substitution?.notice)
          notices.set(threadId, choice.substitution.notice);
        return withFallback(choice);
      };
      /*
       * Conversation first: the person's pick for this thread wins over the agent's, except on a
       * Claude plan. A plan runs the whole agent (#365), so a pick saved on the conversation before
       * the agent moved to the plan must not keep driving the run (#370). Picking another model
       * writes the agent back as well, so the agent is what answers again.
       */
      const onPlan = isAgentOnlyProvider(agent?.model?.provider);
      const conversation = onPlan ? null : applicable(row?.saved);
      if (conversation)
        return remember(
          await catalogueFor(actorId).choose(
            {
              ...conversation,
              provider: conversation.modelProvider ?? undefined,
            },
            atLeast,
            { requireRunnable: true },
          ),
        );
      // The agent's own model, when this run's Bot has one for this deployment's provider. A model
      // withdrawn since it was saved is answered by `choose` with the default, as for a person's pick.
      // Any provider: `choose` matches it against the catalogue and answers the default when the
      // model is gone. Requiring the deployment's provider ignored an agent set to a CommandCode
      // DeepSeek (#230).
      if (agent?.model) {
        // Pace rotation & disabled-account guard (#715): when `rotation === "pace"` or routing
        // metadata is wired, choose among the primary and fallback accounts via
        // `selectAccountForTurn`, never picking an account with `enabled === false`.
        if (agent.rotation === "pace" || deps.accountRoutingInfo) {
          const pool = [
            {
              provider: agent.model.provider,
              model: agent.model.model,
              accountId: agent.model.accountId ?? null,
              effort: agent.model.effort ?? null,
            },
            ...(agent.fallback?.candidates ?? []).map((candidate) => ({
              provider: candidate.provider,
              model: candidate.model,
              accountId: candidate.accountId ?? null,
              effort: candidate.effort ?? null,
            })),
          ];
          const enriched: Array<
            RoutableAccountCandidate & {
              provider: string;
              model: string;
              accountId: string | null;
              effort: string | null;
            }
          > = [];
          for (let i = 0; i < pool.length; i += 1) {
            const entry = pool[i]!;
            const info =
              entry.accountId && deps.accountRoutingInfo
                ? await deps
                    .accountRoutingInfo(actorId, entry.accountId)
                    .catch(() => null)
                : null;
            enriched.push({
              ...entry,
              id: entry.accountId ?? `entry:${i}`,
              label:
                info?.label ??
                entry.accountId ??
                `${entry.provider}/${entry.model}`,
              enabled: info ? info.enabled : true,
              status: info ? info.status : "ok",
              priority: info?.priority ?? i,
              windows: info?.windows,
            });
          }
          const chosen = selectAccountForTurn({
            rotation: agent.rotation ?? "none",
            candidates: enriched,
            nowMs: now(),
          });
          if (chosen) {
            return remember(
              await catalogueFor(actorId).choose(
                {
                  model: chosen.model,
                  accountId: chosen.accountId,
                  provider: chosen.provider,
                  effort: chosen.effort,
                },
                atLeast,
                { requireRunnable: true },
              ),
            );
          }
          // If the primary itself was disabled and no fallback is eligible, fall through to default.
          if (enriched[0]?.enabled === false) {
            return remember(
              await catalogueFor(actorId).choose(undefined, atLeast, {
                requireRunnable: true,
              }),
            );
          }
        }
        return remember(
          await catalogueFor(actorId).choose(
            {
              model: agent.model.model,
              accountId: agent.model.accountId,
              provider: agent.model.provider,
              effort: agent.model.effort ?? null,
            },
            atLeast,
            { requireRunnable: true },
          ),
        );
      }
      return remember(
        await catalogueFor(actorId).choose(undefined, atLeast, {
          requireRunnable: true,
        }),
      );
    },

    /**
     * What the last run in this thread had to say about the model it used, once (#188).
     *
     * Read by the headless runners after the turn, prefixed to what the Bot said and then cleared,
     * so the person learns why the answer came from another model without a second copy next time.
     */
    noticeForThread(threadId: string): string | undefined {
      const notice = notices.get(threadId);
      notices.delete(threadId);
      return notice;
    },
  };
}

export type ModelChoices = ReturnType<typeof createModelChoices>;

/**
 * `GET` and `PUT /api/channels/:channelId/model`: one person's pick for one conversation.
 *
 * Answers `{ model, effort }`, null meaning the default for each. A conversation the person is not
 * in has no mapping row for them, so it is a 404 like any conversation they cannot see.
 */
export function createModelChoiceRoutes(
  choices: ModelChoices,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);
  routes.onError((error, context) => {
    if (error instanceof ModelChoiceError)
      return context.json({ error: error.message }, error.status);
    console.error(
      JSON.stringify({ type: "model-choice-route-error", error: error.name }),
    );
    return context.json({ error: "Couldn't save the model. Try again." }, 500);
  });

  routes.post("/:channelId/model-offer", async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      accept?: unknown;
    } | null;
    if (typeof body?.accept !== "boolean")
      return context.json({ error: "Say whether to accept the offer." }, 400);
    const answer = body.accept
      ? await choices.acceptOffer(
          context.var.actor.id,
          context.req.param("channelId"),
        )
      : await choices.declineOffer(
          context.var.actor.id,
          context.req.param("channelId"),
        );
    return context.json(answer);
  });
  routes.get("/:channelId/model", async (context) =>
    context.json(
      await choices.read(context.var.actor.id, context.req.param("channelId")),
    ),
  );

  routes.put("/:channelId/model", async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      model?: unknown;
      effort?: unknown;
      accountId?: unknown;
    } | null;
    const picked = body?.model;
    const effort = body?.effort ?? null;
    if (picked !== null && (typeof picked !== "string" || !picked.trim()))
      return context.json(
        { error: "Send a model id, or null for the default." },
        400,
      );
    if (effort !== null && (typeof effort !== "string" || !effort.trim()))
      return context.json(
        { error: "Send an effort, or null for the model's own." },
        400,
      );
    return context.json(
      await choices.save(context.var.actor.id, context.req.param("channelId"), {
        model: picked === null ? null : picked.trim(),
        effort: effort === null ? null : effort.trim().toLowerCase(),
        ...(typeof body?.accountId === "string" && body.accountId.trim()
          ? { accountId: body.accountId.trim() }
          : {}),
      }),
    );
  });

  return routes;
}
