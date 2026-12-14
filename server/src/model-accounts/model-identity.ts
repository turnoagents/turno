/**
 * The same model, as two accounts spell it (#621).
 *
 * A connected account may list a model under the provider's route prefix (`deepseek/deepseek-v4.1-flash`
 * on CommandCode) while another lists the model itself (`deepseek-v4.1-flash` on OpenCode Go). The
 * prefix is the route, not another model: the fallback may look for the same model across accounts,
 * but it must never turn this into "a similar model is good enough".
 *
 * Only the route prefix is removed, and only whole path segments are removed. Family and version
 * stay in the comparison, so `deepseek-v4.1-flash` never matches `deepseek-v4.1-pro` or a different
 * version, and a gateway alias (`fast`) stays a different model from whatever it fronts.
 */
export function modelFamilyId(id: string): string {
  const trimmed = id.trim().toLowerCase();
  const last = trimmed.split("/").filter(Boolean).at(-1);
  return last ?? trimmed;
}

/** Whether two ids name the same model under different account routes. */
export function sameModelFamily(left: string, right: string): boolean {
  return modelFamilyId(left) === modelFamilyId(right);
}
