import type { CatalogueEntry } from "./catalogue";
import { builtinGoogleOAuthClient } from "./google-builtin";

/**
 * Whether the person pressing Connect may have this app added to the deployment by that press,
 * without an administrator (#373).
 *
 * THE ONLY APPS: those that register their own OAuth client (RFC 7591, `clientRegistration:
 * "dynamic"`) or Google apps using Turno's built-in OAuth client in the personal edition (#809).
 * An app that needs an administrator-supplied OAuth client, a shared key this deployment holds, or
 * a custom address stays with an administrator.
 */
export function canEnableOnConnect(input: {
  entry: Pick<CatalogueEntry, "key" | "auth" | "host"> | undefined;
  added: boolean;
  /** Whether the route knows the person asking. Undefined refuses. */
  person: string | undefined;
}): boolean {
  const { entry, added, person } = input;
  if (!entry || added || !person) return false;
  if (entry.host === null) return false;
  if (entry.auth.kind !== "user-oauth") return false;
  return (
    entry.auth.clientRegistration === "dynamic" ||
    builtinGoogleOAuthClient(entry.key) !== null
  );
}
