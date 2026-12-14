import { ClientError } from "@/lib/client";

/**
 * Whether a failed request is OpenBot saying nobody is signed in: a 401 in OpenBot's own answer,
 * JSON from the API. That, and only that, is what ends a sign-in in this app (the `_authed` gate).
 *
 * Never anything else, however the request failed: a network that dropped, a timeout, a 5xx, a 429,
 * a proxy's page, or a 401 that is not OpenBot's JSON keeps the person signed in.
 *
 * Ported from CopilotKit/OpenBot, #2816 (MIT).
 */
export function refusedAsSignedOut(error: unknown): boolean {
  return (
    error instanceof ClientError &&
    error.status === 401 &&
    error.body !== undefined
  );
}
