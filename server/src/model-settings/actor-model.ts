import type { RuntimeModel } from "../copilot";

/**
 * The installation's saved default, applied to the model a run starts from.
 *
 * A plan belongs to the installation, not to the model name. Replacing only `provider` and
 * `defaultModel` used to drop `plan`, sending a plan-backed installation down the API-key path the
 * moment an admin changed its model. `listed` says the name came from the plan's own listing, which
 * is where the admin chose it; without it the harness never receives the name.
 */
export function withInstallationModel(
  base: RuntimeModel,
  saved: { provider: "openai" | "anthropic"; model: string } | null,
): RuntimeModel {
  if (!saved) return base;
  return {
    ...base,
    provider: saved.provider,
    defaultModel: saved.model,
    ...(base.plan ? { listed: true } : {}),
  };
}
