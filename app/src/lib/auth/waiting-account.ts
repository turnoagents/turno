import { tryClient } from "@/lib/client";

/**
 * Whether one `/api/me` answer is a signed-in account that has no role yet.
 *
 * THE CONTRACT IS THE ANSWER ITSELF (`448-vertice/CONTRATO-TELA.md`): `GET /api/me` answers **200**
 * with `user.role` absent. Absent, never null, and never a third value — a `"guest"` role would make
 * every existing `role === "admin"` comparison fall through silently, while an absent property is
 * what a `=== undefined` catches and what the server's own guard already refuses.
 *
 * Nothing here decides access. The server refuses every workspace route to this account whatever
 * this page draws; the page only stops the web app from mounting a shell around an account that has
 * nothing in it.
 */

/** The shape this module needs from `/api/me`, so it does not depend on the app's user type. */
type Answered = { user?: { role?: unknown } | null };

/** Whether an `ok` answer carries an account without a role. */
export function isWaitingAccount(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const user = (body as Answered).user;
  if (!user || typeof user !== "object") return false;
  return user.role === undefined;
}

/**
 * Ask the server once, for a page opened directly at a signed-in address.
 *
 * The app's own gate asks first and this answers from the same request; this is only for the case
 * where the query was served from cache and nothing has looked yet.
 */
export async function readWaitingAccount(): Promise<boolean> {
  const response = await tryClient("/api/me").catch(() => null);
  if (!response?.ok) return false;
  return isWaitingAccount(await response.json().catch(() => null));
}
