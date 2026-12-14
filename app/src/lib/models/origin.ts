import type { ModelSource } from "./queries";

/**
 * Where the model in use comes from, as the conversation menu says it.
 *
 * `subscription` is a plan the person signed in with; `yours` is the key they brought; `company`
 * is the installation's own model. The catalogue says who serves the models, while `/api/me/model-settings`
 * says whose credential is in force, so the answer needs both. Null when neither source can say —
 * a server older than the per-person route, or a catalogue with no source — and the menu then
 * shows no origin rather than guessing one.
 *
 * Nexus will replace this derivation with an explicit field when per-person subscriptions land;
 * keeping it pure and tested is what makes that swap a one-function change.
 */
export type ModelOrigin = "subscription" | "yours" | "company";

export function modelOrigin(
  source: ModelSource | string | undefined,
  personal: "you" | "install" | undefined,
): ModelOrigin | null {
  /*
   * A plan wins over the credential scope: a ChatGPT or Claude sign-in is the person's
   * subscription even while the installation is the fallback for everything else.
   */
  if (source === "chatgpt" || source === "claude") return "subscription";
  if (!source) return null;
  if (personal === "you") return "yours";
  if (personal === "install") return "company";
  return null;
}

/** The locale key the menu shows for an origin. */
export function modelOriginLabel(
  origin: ModelOrigin,
): "Your subscription" | "Your key" | "Company AI" {
  switch (origin) {
    case "subscription":
      return "Your subscription";
    case "yours":
      return "Your key";
    case "company":
      return "Company AI";
  }
}

/**
 * WHERE ONE MODEL COMES FROM, from the model itself (`SCRUM` 15/11, #104).
 *
 * The header used to say one origin for the whole list — "AI gateway · Company AI" — and the
 * connectors that serves were the catalogue's, not the row's. With a personal plan connected
 * beside the installation's gateway, the header named the company for models the person's own
 * subscription serves.
 *
 * A model that names an account is described by THAT account (`account.via`): a signed-in plan is
 * a subscription, a pasted key is a key. A model with no account comes from the installation's own
 * model, so it is the company's, and an account that does not say how it is signed in falls back to
 * that same sentence rather than guessing.
 *
 * Null only when the catalogue cannot say at all, which is the older-server case the caller handles
 * by showing nothing.
 */
export function modelRowOrigin(model: {
  account?: { via?: "subscription" | "key" };
}): ModelOrigin {
  // No account on the row: the installation's own model, whatever the person's credentials are.
  if (!model.account) return "company";
  return model.account.via === "key" ? "yours" : "subscription";
}
