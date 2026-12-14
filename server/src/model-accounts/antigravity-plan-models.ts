import type { AntigravityPlanAccount } from "../agents/antigravity-plan";
import type { Capability, ModelOption } from "../model-catalogue";

/*
 * THE MODELS AN ANTIGRAVITY PLAN OFFERS THE PICKER.
 *
 * The plan runs a whole Bot through the official Antigravity CLI (`antigravity acp`), so these are
 * `agentOnlyModels` of the catalogue: listed for the Bot, never a conversation's route. The ids are
 * the CLI's own model slugs (`antigravity models`); the labels are the names Google's CLI prints.
 * A model the CLI later retires fails visibly in the run instead of being silently replaced.
 */
export const ANTIGRAVITY_PLAN_MODELS = [
  ["gemini-4-neon-high", "Gemini 4 Neon (High)", "current"],
  ["gemini-4-neon-medium", "Gemini 4 Neon (Medium)", "current"],
  ["gemini-4-carbon-high", "Gemini 4 Carbon (High)", "current"],
  ["gemini-4-carbon-medium", "Gemini 4 Carbon (Medium)", "current"],
  ["gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)", "current"],
  ["gemini-4-hydrogen-medium", "Gemini 4 Hydrogen (Medium)", "current"],
  ["gemini-3.8-flash-high", "Gemini 3.8 Flash (High)", "older"],
  ["gemini-3.8-flash-medium", "Gemini 3.8 Flash (Medium)", "older"],
] as const;

/** The picker's rows for the connected plans of one person. */
export function antigravityPlanOptions(
  accounts: readonly Pick<
    AntigravityPlanAccount,
    "id" | "email" | "label" | "connected"
  >[],
  capabilitiesFor: (id: string) => Capability | undefined = () => undefined,
): ModelOption[] {
  return accounts
    .filter((account) => account.connected)
    .flatMap((account) =>
      ANTIGRAVITY_PLAN_MODELS.map(([id, label, tier]): ModelOption => {
        const efforts = capabilitiesFor(id)?.efforts;
        return {
          id,
          label,
          tier,
          isNew: false,
          vendor: "Google",
          provider: "antigravity-plan",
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
