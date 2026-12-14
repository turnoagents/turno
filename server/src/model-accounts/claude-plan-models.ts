import type { ClaudeCodeAccount } from "../agents/claude-code";
import type { Capability, ModelOption } from "../model-catalogue";

/*
 * THE MODELS A CLAUDE PLAN OFFERS THE PICKER (#365, #370). A plan runs a whole Bot through the
 * official CLI (`claudeCode: true` in the provisioner), so these are `agentOnlyModels` of the
 * catalogue: listed, never a conversation's route.
 *
 * Only ids the official sources name. The current line is on the Models overview
 * (platform.claude.com/docs/en/docs/about-claude/models/overview) with its API IDs. The older ones
 * are the predecessors that page names (Opus 5, Sonnet 5, Haiku 4.5) and that the pinned CLI
 * (2.1.325) knows by these ids. Retired models (Opus 4.1, Opus 4, Sonnet 4) are not listed.
 *
 * Order is the picker's: Opus, Sonnet, Haiku, Fable, then the older ones in the same order.
 */
export const CLAUDE_PLAN_MODELS = [
  ["claude-opus-5-5", "Claude Opus 5.5", "current"],
  ["claude-sonnet-5-5", "Claude Sonnet 5.5", "current"],
  ["claude-haiku-5-5", "Claude Haiku 5.5", "current"],
  ["claude-fable-5-2", "Claude Fable 5.2", "current"],
  ["claude-opus-5", "Claude Opus 5", "older"],
  ["claude-sonnet-5", "Claude Sonnet 5", "older"],
  ["claude-haiku-4-5", "Claude Haiku 4.5", "older"],
] as const;

/*
 * THE CLI'S OWN LEVELS WHEN models.dev IS SILENT (CEO, 13/12: "ao clicar no Claude nos modelos não
 * mostra as opções de effort"). The Mac's server often has no models.dev answer for the newest ids,
 * and the plan runs through the official CLI anyway: `claude --help` lists `--effort <level>` as
 * low, medium, high, xhigh, max. Haiku 4.5 takes none and keeps no column.
 */
export const CLAUDE_CLI_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const NO_EFFORT = new Set(["claude-haiku-4-5"]);

/*
 * FABLE IS NOT IN THE US$ 20 PLAN (CEO, 13/12). `claude auth status --json` names the plan in
 * `subscriptionType` ("pro" for the US$ 20 one, "max" above it); a Pro account does not list Fable,
 * so a Bot is never pointed at a model its own plan refuses. An unknown plan keeps the full list.
 */
const PRO_PLAN = new Set(["pro"]);
const PRO_EXCLUDED = new Set(["claude-fable-5-2"]);
const planOf = (account: { plan?: string | null }) =>
  (account.plan ?? "").trim().toLowerCase();

/**
 * The picker's rows for the connected plans of one person: one row per model per connected account.
 *
 * The thinking levels are models.dev's for the model (`capabilitiesFor("anthropic", id)`), never a
 * list written here (#393): a model it does not know, or that takes none (Haiku 4.5), shows no
 * thinking column.
 */
export function claudePlanOptions(
  accounts: readonly (Pick<
    ClaudeCodeAccount,
    "id" | "email" | "label" | "connected"
  > & { plan?: string | null })[],
  capabilitiesFor: (id: string) => Capability | undefined = () => undefined,
): ModelOption[] {
  return accounts
    .filter((account) => account.connected)
    .flatMap((account) =>
      CLAUDE_PLAN_MODELS.filter(
        ([id]) => !(PRO_PLAN.has(planOf(account)) && PRO_EXCLUDED.has(id)),
      ).map(([id, label, tier]): ModelOption => {
        const known = capabilitiesFor(id)?.efforts;
        const efforts =
          known && known.length > 0
            ? known
            : NO_EFFORT.has(id)
              ? undefined
              : CLAUDE_CLI_EFFORTS;
        return {
          id,
          label,
          tier,
          isNew: false,
          vendor: "Anthropic",
          provider: "claude-code",
          ...(efforts && efforts.length > 0 ? { efforts } : {}),
          ...(tier === "current" && efforts?.includes("max")
            ? { defaultEffort: "max" }
            : {}),
          account: {
            id: account.id,
            label: account.email ?? account.label,
            via: "subscription",
          },
        };
      }),
    );
}
