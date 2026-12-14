import { timingSafeEqual } from "node:crypto";
import type { BaseEvent } from "@ag-ui/client";
import type { Env, Hono } from "hono";
import { type Observable, tap } from "rxjs";
import { LONG_POLL_HEADER, longPollWaitMs } from "./long-poll";
import {
  isModelUnavailableMessage,
  reportModelRejected,
} from "./model-rejection";

export type DesktopConnectionFailure =
  | { connection: "model"; code: "provider_authentication_failed" }
  | { connection: "intelligence"; code: "intelligence_authentication_failed" }
  | { connection: "organization"; code: "organization_authentication_failed" };

const failures = new Map<
  DesktopConnectionFailure["connection"],
  DesktopConnectionFailure
>();

/*
 * DESKTOPS HOLDING A READ (#2663). The native watcher asks with `?wait=`; it used to ask every two
 * seconds, all day. A read waits here until a failure is recorded or cleared, the wait is over, or
 * the client hangs up. In memory, like the failures: a restart ends both.
 */
const waiters = new Set<() => void>();

function notifyWaiters() {
  for (const wake of [...waiters]) wake();
}

function waitForChange(
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      waiters.delete(finish);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    timer = setTimeout(finish, Math.max(0, timeoutMs));
    waiters.add(finish);
    if (signal?.aborted) {
      finish();
      return;
    }
    signal?.addEventListener("abort", finish, { once: true });
  });
}

/** Session-only signal for the native host. Never retains provider messages or credentials. */
export function recordDesktopConnectionFailure(
  failure: DesktopConnectionFailure,
): void {
  failures.set(failure.connection, failure);
  notifyWaiters();
}

export function clearDesktopConnectionFailure(
  connection: DesktopConnectionFailure["connection"],
): void {
  failures.delete(connection);
  notifyWaiters();
}

export function mountDesktopConnectionFailure<T extends Env>(
  app: Hono<T>,
  hostToken: string | undefined,
): void {
  const expected = hostToken?.trim();
  if (!expected) return;
  app.get("/api/desktop/connection-failure", async (context) => {
    const offered = context.req.header("x-openbot-desktop-host-token") ?? "";
    const a = Buffer.from(offered),
      b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b))
      return context.json({ error: "unauthorised" }, 401);
    context.header("Cache-Control", "no-store");
    const waitMs = longPollWaitMs(context.req.query("wait"));
    if (waitMs !== null && waitMs > 0) {
      /*
       * HOLD THE READ (#2663). A refusal recorded or cleared wakes it at once; otherwise it answers
       * at the end of the wait. The header says it was held, so the client asks again at once.
       */
      const signal = context.req.raw.signal;
      const deadline = Date.now() + waitMs;
      while (failures.size === 0) {
        const left = deadline - Date.now();
        if (left <= 0 || signal.aborted) break;
        await waitForChange(left, signal);
      }
      context.header(LONG_POLL_HEADER, "25");
    }
    return context.json(failures.values().next().value ?? null);
  });
}

/** Only provider SDK errors qualify; a harness HTTP 401 is a different credential.
 * A provider 403 can mean missing project/resource permission, not expired credentials.
 */
export function isModelAuthenticationError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "OpenBotModelAuthenticationError") return true;
  if (
    error.name === "AI_APICallError" &&
    "statusCode" in error &&
    error.statusCode === 401
  )
    return true;
  return (
    error.cause !== error &&
    error.cause instanceof Error &&
    isModelAuthenticationError(error.cause)
  );
}

export function observeModelConnection(
  stream: Observable<BaseEvent>,
): Observable<BaseEvent> {
  return stream.pipe(
    tap({
      next: (event) => {
        if (
          event.type === "RUN_ERROR" &&
          event.code === "OPENBOT_MODEL_AUTH_REQUIRED"
        ) {
          recordDesktopConnectionFailure({
            connection: "model",
            code: "provider_authentication_failed",
          });
        } else if (
          event.type === "RUN_ERROR" &&
          isModelUnavailableMessage(
            String((event as { message?: unknown }).message ?? ""),
          )
        ) {
          // The provider no longer serves this model to this credential: read the listing again
          // now rather than at the next scheduled refresh, so the picker and the default drop it.
          reportModelRejected();
        } else if (
          event.type === "TEXT_MESSAGE_CONTENT" ||
          event.type === "TOOL_CALL_START"
        ) {
          clearDesktopConnectionFailure("model");
        }
      },
      error: (error: unknown) => {
        if (isModelAuthenticationError(error))
          recordDesktopConnectionFailure({
            connection: "model",
            code: "provider_authentication_failed",
          });
        else if (
          error instanceof Error &&
          isModelUnavailableMessage(
            `${error.message} ${error.cause instanceof Error ? error.cause.message : ""}`,
          )
        )
          reportModelRejected();
      },
    }),
  );
}
