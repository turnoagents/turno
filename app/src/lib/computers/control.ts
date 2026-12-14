import { refusedAsSignedOut } from "@/lib/auth/signed-out";
import { ClientError, tryClient } from "@/lib/client";

/**
 * Handing control of a Bot's computer to a person, and back.
 *
 * Plain functions rather than factories, and every one of them fails closed. Nothing here is cached:
 * who holds the wheel is a fact about this second, and a stale copy of it would be worse than no
 * copy — it would show somebody a screen they cannot drive, or let them think they can.
 *
 * The reads answer `null` on failure rather than throwing. A panel that cannot say who is driving
 * should say nothing, not tear down the screen the person is looking at.
 */

export type { ComputerControlState as ControlState } from "@openbot/shared/computer-control";

import {
  COMPUTER_NOT_RUNNING,
  type ComputerControlState as ControlState,
  type RequestHelpInput,
} from "@openbot/shared/computer-control";

/**
 * A control read answered, and the answer.
 *
 * `absent` is the server saying there is no such computer — 404 — rather than a read that did not
 * come back. The two were the same `null`, so a Bot with no computer was polled forever, twice a
 * second, each answer a 404 (#102). A caller that knows the difference can stop asking; a caller
 * that does not still sees "nothing to show".
 */
export type ControlRead = {
  state: ControlState | null;
  /**
   * No computer answered, and asking again this second would not change that: the server says there
   * is no such computer (404), or that this Bot's computer is not running (503 with
   * `code: "computer_not_running"`). Both are facts about the Bot, not a hiccup in the network; the
   * poll stops and waits for something that knows better. A 5xx that is the deployment failing is
   * not this.
   */
  absent: boolean;
  /**
   * The session is gone (401): the read is not retried on the one-second pace; the control hook
   * invalidates the session query so the app goes to sign-in instead of repeating forever. (#2816)
   */
  signedOut?: boolean;
  /**
   * This was a timeout or a 503, not an answer: the computer did not say who holds the wheel. The
   * next read waits the settled pace instead of adding another hold to the browser's connections
   * (#694). A good state or anything the person does brings the full pace back.
   */
  settled?: boolean;
};

/**
 * The one refusal that means "no computer here yet".
 *
 * The review copy answered this, not 404 (#102): the route exists, the Bot has no computer running,
 * and every read was that answer twice a second. The code is the contract; the sentence is kept for
 * servers older than it, because translating or rewording it must not bring the poll back.
 */
const NO_COMPUTER = /computer isn't running|no such computer/i;

function saysNoComputer(status: number, body: unknown): boolean {
  if (status === 404) return true;
  if (status !== 503 || !body || typeof body !== "object") return false;
  const said = body as { code?: unknown; error?: unknown };
  if (said.code === COMPUTER_NOT_RUNNING) return true;
  return NO_COMPUTER.test(String(said.error ?? ""));
}

async function callControl(
  computerId: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<ControlRead> {
  let response: Response;
  try {
    response = await tryClient(
      `/api/computers/${encodeURIComponent(computerId)}${path}`,
      { ...(body === undefined ? {} : { method: "POST", body }), signal },
    );
  } catch (error) {
    /*
     * A refused request keeps its status: 404 here is the deployment saying this Bot has no
     * computer, which is an answer, not an outage.
     */
    const absent = error instanceof ClientError && error.status === 404;
    return {
      state: null,
      absent,
      signedOut: refusedAsSignedOut(error),
      // A request that did not come back is the other half of #694: wait before holding another
      // connection on the same question.
      ...(absent ? {} : { settled: true }),
    };
  }
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const absent = saysNoComputer(response.status, body);
    return {
      state: null,
      absent,
      // Only OpenBot's own 401: a proxy's page is a missed read, not a sign-out (#2816).
      signedOut: response.status === 401 && body !== null,
      // 503 means the computer did not answer in time; the poll waits instead of stacking reads.
      // A quick 5xx from elsewhere is not a held connection, and keeps the ordinary pace.
      ...(response.status === 503 ? { settled: true } : {}),
    };
  }
  const value: unknown = await response.json().catch(() => null);
  if (!value || typeof value !== "object" || !("holder" in value))
    return { state: null, absent: false, settled: true };
  if (value.holder !== "bot" && value.holder !== "human")
    return { state: null, absent: false, settled: true };
  return { state: value as ControlState, absent: false };
}

/**
 * The reason a request for the wheel gave, when the Bot raised it: what the Bot needs the person for. A person's own
 * take (`manual`) carries the app's own words for asking ("I want to take control of the browser."), and echoing them
 * back read as though the person had said them. Nothing then, and nothing for a request this state does not describe.
 */
export function botsReason(control: ControlState | null): string | undefined {
  return control?.request && control.request.source !== "manual"
    ? control.reason
    : undefined;
}

export function readControl(
  computerId: string,
  requestId?: string,
  signal?: AbortSignal,
): Promise<ControlState | null> {
  return readControlOutcome(computerId, requestId, signal).then(
    (read) => read.state,
  );
}

/**
 * The same read, saying whether the answer was "no such computer" rather than "nothing to show".
 *
 * The poller needs the difference: a 404 is a fact about this Bot, and asking again twice a second
 * cannot change it (#102).
 */
export function readControlOutcome(
  computerId: string,
  requestId?: string,
  signal?: AbortSignal,
): Promise<ControlRead> {
  return callControl(
    computerId,
    `/control${requestId ? `?requestId=${encodeURIComponent(requestId)}` : ""}`,
    undefined,
    signal,
  );
}

export async function takeControl(computerId: string, requestId?: string) {
  const id =
    requestId ??
    (
      await callControl(computerId, "/control/request", {
        reason: "I want to take control of the browser.",
        // A person's own take, so nothing shows its reason back to them as though the Bot had asked.
        source: "manual",
      } satisfies RequestHelpInput)
    ).state?.request?.id;
  return id
    ? callControl(computerId, "/control/take", { requestId: id }).then(
        (read) => read.state,
      )
    : null;
}

export function releaseControl(computerId: string, requestId: string) {
  return callControl(computerId, "/control/release", { requestId }).then(
    (read) => read.state,
  );
}

export function cancelControl(computerId: string, requestId: string) {
  return callControl(computerId, "/control/cancel", { requestId }).then(
    (read) => read.state,
  );
}

/**
 * Supply a secret synchronously and never echo the value back to the UI.
 *
 * The one call here that reports why it failed, because a person is waiting on the answer and a
 * silent failure would leave them typing into something that is not listening.
 */
export async function supplySecret(
  computerId: string,
  text: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await tryClient(
      `/api/computers/${computerId}/human/secret`,
      { method: "POST", body: { text } },
    );
    if (response.ok) return { ok: true };
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    return {
      ok: false,
      error: body?.error ?? "Couldn't type that into the page. Try again.",
    };
  } catch {
    return {
      ok: false,
      error: "Couldn't reach the agent's computer. Try again.",
    };
  }
}

/**
 * Serializes human input requests without blocking the caller; ordering matters for typed secrets.
 */
let inputQueue: Promise<unknown> = Promise.resolve();

/**
 * Send one human input event. Returns immediately; delivery is ordered.
 */
export function sendHumanInput(
  computerId: string,
  kind: "click" | "type" | "key" | "scroll",
  body: Record<string, unknown>,
): void {
  inputQueue = inputQueue
    .then(() =>
      tryClient(`/api/computers/${computerId}/human/${kind}`, {
        method: "POST",
        body,
      }),
    )
    // Fire-and-forget: the user can see/retry input failures, while the input queue must keep moving.
    .catch(() => undefined);
}
