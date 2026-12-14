import { join } from "node:path";

/**
 * Where the model-account pool finds Hermes. This is deliberately separate from the OAuth wiring
 * (HERMES_OAUTH_*): the account pool runs on the platform's own runtime, installed by
 * server/scripts/hermes-runtime-install.sh, and never falls back to the operator's ~/.hermes.
 */
export function modelAccountsHermesFromEnv(
  env: Record<string, string | undefined>,
  home: string,
): { source: string; python: string } {
  const source =
    env.HERMES_MODEL_ACCOUNTS_SOURCE?.trim() ||
    join(home, ".openbot", "hermes-runtime", "src");
  const python = env.HERMES_MODEL_ACCOUNTS_PYTHON?.trim() || "python3";
  return { source, python };
}
