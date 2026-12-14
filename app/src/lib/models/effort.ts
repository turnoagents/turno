import i18n from "@/i18n";
import type { ConversationModel, ModelCatalogue, ModelOption } from "./queries";

/**
 * The thinking effort a model runs at, beside the model itself.
 *
 * A pick is what the picker shows: always a model, because something always runs, and an effort
 * only where the person chose one. What is saved is the same pick with each default written as
 * null (`requestFor`), so a default follows the model and the provider rather than being pinned.
 */
export type ModelPick = {
  model: string;
  effort: string | null;
  /**
   * The account the model was listed under, when the catalogue says (`SCRUM` 15/11, #104). Two
   * accounts can serve one model, and the model id alone then cannot say whose credential to spend.
   */
  accountId?: string | null;
};

const EFFORT_LABELS: Record<string, string> = {
  off: "Off",
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

/** An effort as a person reads it. One the list does not know is shown as given, capitalised. */
export function effortLabel(effort: string): string {
  return i18n.t(
    EFFORT_LABELS[effort] ?? effort.charAt(0).toUpperCase() + effort.slice(1),
  );
}

/** Whether a model takes an effort at all. One that does not shows no thinking control. */
export function thinks(model: ModelOption | undefined): boolean {
  return (model?.efforts?.length ?? 0) > 0;
}

/** Whether a model accepts this effort. Null, the model's own default, is never "accepted". */
export function accepts(
  model: ModelOption | undefined,
  effort: string | null,
): effort is string {
  return effort !== null && (model?.efforts?.includes(effort) ?? false);
}

/**
 * The effort to name beside a model: the one chosen, else the model's own default when its provider
 * says what that is. Undefined for a model that takes none, or whose default is unknown.
 */
export function shownEffort(
  model: ModelOption | undefined,
  effort: string | null,
): string | undefined {
  if (!thinks(model)) return undefined;
  if (accepts(model, effort)) return effort;
  return model?.defaultEffort;
}

/** Another model, keeping the effort when that model accepts it, else its own default. */
export function switchModel(pick: ModelPick, next: ModelOption): ModelPick {
  return {
    model: next.id,
    effort: accepts(next, pick.effort) ? pick.effort : null,
    // The account follows the model: picking one of another account switches the credential.
    ...(next.account ? { accountId: next.account.id } : {}),
  };
}

export function optionFor(
  catalogue: ModelCatalogue | undefined,
  id: string | null | undefined,
  accountId?: string | null,
): ModelOption | undefined {
  if (!id) return undefined;
  const sameId = catalogue?.models.filter((model) => model.id === id) ?? [];
  /*
   * TWO ACCOUNTS, ONE MODEL ID (`SCRUM` 15/11, #104). The saved pick names the account it was listed
   * under; without reading that first, the same id would always resolve to the first account and the
   * picker would show an account the person did not choose.
   */
  return (
    (accountId
      ? sameId.find((model) => model.account?.id === accountId)
      : undefined) ?? sameId[0]
  );
}

/**
 * What a picker shows for a saved pick: the saved model when the catalogue still offers it,
 * otherwise the default, and the saved effort only where that model accepts it.
 */
export function shownPick(
  saved: ConversationModel | null | undefined,
  catalogue: ModelCatalogue | undefined,
): ModelPick | undefined {
  if (!catalogue) return undefined;
  const option =
    optionFor(catalogue, saved?.model, saved?.accountId) ??
    optionFor(catalogue, catalogue.default);
  const model = option?.id ?? catalogue.default;
  const effort = saved?.effort ?? null;
  return {
    model,
    effort: accepts(option, effort) ? effort : null,
    ...(option?.account ? { accountId: option.account.id } : {}),
  };
}

/**
 * What to save for a pick: null for the default model, and null for the model's own default effort
 * or one it does not accept, so the server is never asked for an effort it would refuse.
 */
export function requestFor(
  pick: ModelPick,
  catalogue: ModelCatalogue | undefined,
): ConversationModel {
  const option = optionFor(catalogue, pick.model, pick.accountId);
  const effort =
    accepts(option, pick.effort) && pick.effort !== option?.defaultEffort
      ? pick.effort
      : null;
  return {
    model: pick.model === catalogue?.default ? null : pick.model,
    effort,
    ...(pick.accountId ? { accountId: pick.accountId } : {}),
  };
}

/** The model an agent has saved for itself, as the picker and the run see it. */
export type AgentPlanPick = {
  provider?: string | null;
  model: string;
  effort?: string | null;
  accountId?: string | null;
};

/**
 * The pick the picker shows while the agent is on a Claude plan (#370): the agent's own model, effort
 * and account. The server answers a run with the plan before any conversation's pick, so this is the
 * model that runs. Undefined when the agent is not on a plan, and the conversation's pick shows.
 */
export function planShownPick(
  plan: AgentPlanPick | null | undefined,
  /*
   * The catalogue the server will choose from. Passed as `null` while it loads, and the plan is
   * not shown yet; passed with a listing, the plan is shown only when that listing serves it. An
   * agent whose Claude plan is not connected used to be named in the chip while the run fell back
   * to the real default (#558).
   */
  catalogue?: ModelCatalogue | null,
): ModelPick | undefined {
  if (!plan) return undefined;
  if (catalogue !== undefined) {
    if (!catalogue) return undefined;
    /*
     * THE SAME MODEL ID ON ANOTHER PROVIDER IS NOT THE PLAN (#558b). CommandCode, Anthropic keys
     * and the plans can all list `claude-haiku-5-5`; the server matches the plan's provider
     * (`claude-code`) too, so an id-only match named a model the run would not use and hid the
     * CommandCode default that actually answered.
     *
     * THE PLAN ALSO NEEDS ITS ACCOUNT. A plan pick with no account (a migrated reservation) is
     * refused by the provisioner and by `choose`, which both match the account id; the deployment
     * model answers instead. With no account named there is no plan to show.
     */
    const provider = plan.provider ?? "claude-code";
    const accountId = plan.accountId ?? null;
    const served =
      accountId !== null &&
      catalogue.models.some(
        (model) =>
          model.id === plan.model &&
          model.provider === provider &&
          model.account?.id === accountId &&
          model.notInPlan !== true,
      );
    if (!served) return undefined;
  }
  return {
    model: plan.model,
    effort: plan.effort ?? null,
    accountId: plan.accountId ?? null,
  };
}

/**
 * What the picker shows while the agent has a plan of its own (#558b).
 *
 * The server tries the plan first and, when the catalogue does not serve it, substitutes the
 * catalogue default — and while the agent is on a plan the conversation's pick is not used at all
 * (#370). So an unserved plan shows the default, never the conversation's stale pick or a model
 * with the same id under another provider.
 */
export function agentShownPick(
  plan: AgentPlanPick | null | undefined,
  catalogue: ModelCatalogue | undefined,
  conversation: ModelPick | undefined,
): ModelPick | undefined {
  const planned = planShownPick(plan, catalogue ?? null);
  if (planned) return planned;
  if (plan && catalogue) return shownPick(null, catalogue);
  return conversation;
}

/**
 * What a run in an existing conversation uses, in the server's own order: the conversation's pick,
 * then the agent's model, then the catalogue default (#544 r3).
 *
 * THE HEADER SHOWED THE FIRST ACCOUNT ON A CONVERSATION WITH NO PICK. The chat read the agent's
 * model only for a Claude plan, because a plan runs the whole agent (#365). Every other provider's
 * agent model also comes before the default on the server (`channels/model-choice.ts`), so a
 * conversation started on the agent's account — the case the Sentinel saw, with the run on the
 * second account and the chip naming the first — showed the catalogue default's account instead.
 *
 * A Claude plan still wins over the conversation, exactly as `agentShownPick` says.
 */
export function conversationShownPick(
  saved: ConversationModel | null | undefined,
  agent: AgentPlanPick | null | undefined,
  catalogue: ModelCatalogue | undefined,
): ModelPick | undefined {
  /*
   * AN EMPTY ROW IS NO PICK. `GET /api/channels/:id/model` answers `{ model: null, effort: null }`
   * for a conversation nobody picked on, and the server reads that as absent (`withoutPending`
   * returns null). Reading it as a pick is what kept the default's first account on screen.
   */
  const picked = saved?.model || saved?.effort ? saved : null;
  if (agent?.provider === "claude-code")
    return agentShownPick(
      agent,
      catalogue,
      picked ? shownPick(picked, catalogue) : undefined,
    );
  if (picked) return shownPick(picked, catalogue);
  if (agent)
    return shownPick(
      {
        model: agent.model,
        effort: agent.effort ?? null,
        accountId: agent.accountId ?? null,
      },
      catalogue,
    );
  return shownPick(null, catalogue);
}
