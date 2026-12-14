import i18n from "@/i18n";
import { desktopShell } from "./shell";

/**
 * The sentence a single-user Turno answers a browser that is not its app (#425).
 *
 * It is the server's `INSTALL_SETUP_REFUSAL`, word for word. The error boundary and the client
 * compare the whole sentence, never the status alone: every other refusal by permission shares the
 * status.
 */
export const ONLY_ITS_OWN_APP =
  "This Turno only opens from its own app. Open or update the Turno app.";

/**
 * The same refusal in the person's language, for the screens that show the message itself (#629).
 * The server's sentence is an identifier here, not prose: it has a translation key.
 */
export function installRefusalMessage(): string {
  return i18n.exists(ONLY_ITS_OWN_APP)
    ? i18n.t(ONLY_ITS_OWN_APP)
    : ONLY_ITS_OWN_APP;
}

/**
 * At most one silent re-entry a minute. Two windows each ask for their own code; a page that keeps
 * failing must not turn into a loop against the server.
 *
 * ONE EXCHANGE ANSWERS EVERY REQUEST THAT WAITED FOR IT. A session ends for the whole page at once,
 * so several requests meet the refusal together: they share the exchange in flight, and one that
 * left before it finished is simply tried again.
 *
 * A FAILURE DOES NOT WAIT THE WHOLE MINUTE. The old code set the minute before it tried, so one
 * transient failure — a server still starting, a code that arrived a moment too late — made every
 * request for the next minute fail without even asking (#629). A success keeps the minute; a
 * failure retries after ten seconds.
 */
const RETRY_AFTER_MS = 60_000;
const FAILURE_RETRY_MS = 10_000;

/**
 * How long an open app waits before renewing in the background. The session lasts 12 h; renewing
 * at 6 h leaves a whole window for a retry and means the person never meets the expiry at all
 * (#629). It is checked when the app next talks to the server, not by a timer that a sleeping Mac
 * would pause.
 */
export const RENEW_AFTER_MS = 6 * 60 * 60_000;

let nextAttemptAt = 0;
let lastEntered = 0;
let renewedAt = Date.now();
let inFlight: Promise<boolean> | null = null;

/**
 * Ask the native shell for a one-use code and exchange it in place, without a navigation.
 *
 * The window keeps its address and its component state — a draft in the composer included — and the
 * caller retries the request that met the refusal. The token never reaches the page: the native
 * side reads it from the vault and returns only the 60-second code. A browser has no shell and
 * answers false, which leaves the "open from the app" page as the honest screen.
 */
export function reenterInstall(askedAt = Date.now()): Promise<boolean> {
  if (inFlight) return inFlight;
  if (lastEntered > 0 && askedAt <= lastEntered) return Promise.resolve(true);
  const shell = desktopShell();
  if (!shell) return Promise.resolve(false);
  const now = Date.now();
  if (now < nextAttemptAt) return Promise.resolve(false);
  nextAttemptAt = now + RETRY_AFTER_MS;
  inFlight = exchange(shell)
    .then((entered) => {
      if (entered) {
        lastEntered = Date.now();
        renewedAt = lastEntered;
        // One exchange a minute, even when the page keeps being refused: no loop.
        nextAttemptAt = lastEntered + RETRY_AFTER_MS;
      } else {
        nextAttemptAt = Date.now() + FAILURE_RETRY_MS;
      }
      return entered;
    })
    .catch((error: unknown) => {
      nextAttemptAt = Date.now() + FAILURE_RETRY_MS;
      throw installError(error);
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/**
 * Renew before the session ends, while the app is open (#629). Called before a request, so a Mac
 * that slept through the interval renews on the first thing the person does, and a request never
 * has to meet the 403 first. A browser has no shell and pays nothing.
 */
export async function renewInstallBeforeExpiry(
  now = Date.now(),
): Promise<boolean> {
  if (!desktopShell()) return false;
  if (now - renewedAt < RENEW_AFTER_MS) return false;
  return reenterInstall(now);
}

async function exchange(
  shell: NonNullable<ReturnType<typeof desktopShell>>,
): Promise<boolean> {
  let code: unknown;
  try {
    code = await shell.invoke("install_entry_code");
  } catch (error) {
    /*
     * The native side refused: a vault that cannot be read, a server that answered something
     * other than an old-server 404. That is a failure to show, not "there is no session" — the
     * refusal page would name the wrong cause.
     */
    throw error instanceof Error ? error : new Error(String(error));
  }
  if (typeof code !== "string" || !code) return false;
  try {
    const to = `${window.location.pathname}${window.location.search}`;
    /*
     * JSON, not the navigation redirect (#629). The server sets the same cookie and answers 200,
     * so the exchange does not depend on a WebView storing a Set-Cookie that arrived on a 303.
     * An older server ignores the header and redirects; the follow below still works there.
     */
    const response = await fetch(
      `/api/install/enter?code=${encodeURIComponent(code)}&to=${encodeURIComponent(to)}`,
      {
        credentials: "include",
        cache: "no-store",
        headers: { accept: "application/json" },
      },
    );
    return response.ok || response.redirected;
  } catch {
    // The exchange itself did not happen: the original 403 is still the honest answer.
    return false;
  }
}

/**
 * A native install failure in the person's language. The shell's own sentences are identifiers
 * here; the detail after them is not shown, because it names internals a person cannot act on.
 */
function installError(error: unknown): Error {
  const raw = error instanceof Error ? error.message : String(error);
  const key = [
    "This page cannot open OpenBot.",
    "Turno could not open its app.",
    "Turno could not ask its app to open.",
    "Turno could not reach its app.",
  ].find((sentence) => raw.startsWith(sentence));
  return new Error(key && i18n.exists(key) ? i18n.t(key) : raw);
}
