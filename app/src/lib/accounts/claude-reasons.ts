import type { TFunction } from "i18next";

/**
 * Why a Claude account cannot be used or read, as the SERVER names it, and the sentence the screen
 * says for each (#467). The server sends a code and never a sentence: it does not know the language
 * of the screen it answers, and a pt-BR phrase on an English screen is a bug.
 *
 * The four first codes come with `needsReconnect`: the login itself is gone, and the one thing the
 * person can do is the Reconnect button — which opens Claude's own sign-in page for THAT account and
 * asks for the code it shows. The sentence says exactly that and nothing more (it does not promise
 * to recover a file). The last three are only about reading the usage; the login is fine, so they
 * say "try again", never "reconnect".
 *
 * `login_expired` is the provider's own verdict (#669): the usage reader got `invalid_grant` for
 * the renewal, so the plan is dead until somebody signs in again — and the account said "working"
 * until this code existed.
 */
export const CLAUDE_REASON_CODES = [
  "not_signed_in",
  "credentials_empty",
  "token_refused",
  "login_expired",
  "read_timeout",
  "read_failed",
  "not_read_yet",
] as const;

export type ClaudeReasonCode = (typeof CLAUDE_REASON_CODES)[number];

/** The codes that mean the person has to sign in again. */
export function reasonNeedsReconnect(code: string | null | undefined): boolean {
  return (
    code === "not_signed_in" ||
    code === "credentials_empty" ||
    code === "token_refused" ||
    code === "login_expired"
  );
}

/**
 * A reason as a sentence. A known code is translated; text that is not a code (another provider's
 * own words, or an older server) is shown as it came; a code this screen does not know says the
 * general sentence, so a code is never printed as if it were a message. Nothing → null.
 */
export function reasonText(
  t: TFunction,
  reason: string | null | undefined,
): string | null {
  const text = reason?.trim();
  if (!text) return null;
  switch (text) {
    case "not_signed_in":
      return t(
        "This account isn't connected. Use Reconnect to sign in to Claude.",
      );
    case "credentials_empty":
      return t(
        "This account's sign-in is empty. Use Reconnect to sign in to Claude again.",
      );
    case "token_refused":
      return t(
        "Claude refused this account's sign-in. Use Reconnect to sign in again.",
      );
    case "login_expired":
      return t(
        "Claude says this account's login expired. Use Reconnect to sign in again.",
      );
    case "read_timeout":
      return t("Claude took too long to answer. Try Refresh usage again.");
    case "read_failed":
      return t("Couldn't read the usage right now. Try again.");
    case "not_read_yet":
      return t("The usage hasn't been read yet. Use Refresh usage.");
    default:
      return /^[a-z0-9_]+$/.test(text)
        ? t("Couldn't read this account's usage. Try again.")
        : text;
  }
}
