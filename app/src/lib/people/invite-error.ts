/**
 * The invitation route answers with a code, not a sentence. The one people hit in normal use is an
 * address that already has an open invitation; it gets a sentence in the person's language here,
 * beside the dialog that shows it, rather than leaving `invitation_open` on screen.
 */
const INVITE_ERROR_KEYS: Record<string, string> = {
  invitation_open: "An invitation is already open for this email.",
};

export function inviteErrorKey(code: string | undefined): string | null {
  return code ? (INVITE_ERROR_KEYS[code] ?? null) : null;
}
