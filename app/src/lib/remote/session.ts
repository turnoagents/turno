/**
 * Shared remote session state for the whole app.
 *
 * `PhoneAccessPage` establishes the link and then unmounts as soon as `/api/me` answers from the
 * computer. Keeping the active `RemoteLink` and its latest `LinkSnapshot` here lets the main app
 * layout observe state transitions, show `LinkPill` only in remote mode, and call `resume()` when
 * the phone wakes from background or regains network connectivity.
 */
import * as React from "react";
import { remoteTransport } from "./install";
import type { RemoteLink } from "./link";
import {
  clearRemoteOfflineData,
  type RemoteOfflineScope,
} from "./offline-cache";
import type { LinkSnapshot } from "./route";

export type RemoteSessionState = {
  /** Whether this page is currently running in remote mode. */
  active: boolean;
  link: RemoteLink | undefined;
  snapshot: LinkSnapshot | undefined;
  computerId: string | undefined;
  userId: string | undefined;
};

let state: RemoteSessionState = {
  active: false,
  link: undefined,
  snapshot: undefined,
  computerId: undefined,
  userId: undefined,
};

const listeners = new Set<() => void>();
let resumeInFlight: Promise<boolean> | undefined;

function emit(): void {
  for (const listener of listeners) listener();
}

function getRemoteSession(): RemoteSessionState {
  return state;
}

function subscribeRemoteSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRemoteSession(): RemoteSessionState {
  return React.useSyncExternalStore(
    subscribeRemoteSession,
    getRemoteSession,
    getRemoteSession,
  );
}

/** Registers the active remote link once the channel is established (or enters offline mode). */
export function setRemoteSession(
  link: RemoteLink,
  snapshot: LinkSnapshot = link.snapshot,
  computerId?: string,
): void {
  state = {
    active: true,
    link,
    snapshot,
    computerId: computerId ?? state.computerId,
    userId: state.userId,
  };
  emit();
}

/**
 * Records the authenticated user for the current remote session so offline caches and outbox rows
 * are scoped per `(computerId, userId)`. Switching accounts wipes cached offline data.
 */
export function setRemoteSessionUser(userId: string | undefined): void {
  if (state.userId && userId && state.userId !== userId) {
    void clearRemoteOfflineData();
  }
  if (state.userId === userId) return;
  state = {
    ...state,
    userId,
  };
  emit();
}

/** Updates the latest snapshot for the active remote link. */
export function updateRemoteSnapshot(
  snapshot: LinkSnapshot,
  link?: RemoteLink,
): void {
  if (snapshot.reason === "revoked") {
    void clearRemoteOfflineData();
  }
  if (!state.active) return;
  if (link && state.link && state.link !== link) return;
  state = {
    ...state,
    active: true,
    link: link ?? state.link,
    snapshot,
  };
  emit();
}

/**
 * Whether the phone is in remote mode and the paired computer is explicitly asleep/absent.
 * Never returns true on `revoked`, `replaced`, `refused`, or desktop/standard web mode.
 */
export function isRemoteComputerAsleep(): boolean {
  return state.active && state.snapshot?.state === "asleep";
}

/** Whether the phone is in remote mode with an active direct or relay link to the computer. */
export function isRemoteOnline(): boolean {
  return (
    state.active &&
    (state.snapshot?.state === "direct" || state.snapshot?.state === "relay")
  );
}

/** Current `(computerId, userId)` scope for remote offline cache and outbox storage. */
export function getRemoteOfflineScope(): RemoteOfflineScope | null {
  if (!state.active || !state.computerId || !state.userId) return null;
  return { computerId: state.computerId, userId: state.userId };
}

/**
 * Tears down the remote session and restores the page's own transport so the user can return to
 * `PhoneAccessPage` and ask for access again.
 *
 * Intentionally preserves offline cache and pending outbox items so normal reconnect actions
 * ("Try again", "Cancel", or `replaced`) never wipe messages waiting for the computer.
 */
export function clearRemoteSession(): void {
  const previous = state.link;
  resumeInFlight = undefined;
  state = {
    active: false,
    link: undefined,
    snapshot: undefined,
    computerId: undefined,
    userId: undefined,
  };
  previous?.disconnect();
  remoteTransport()?.uninstall();
  emit();
}

/**
 * Probes and rebuilds the active link if needed, guaranteeing at most one resume in flight at a
 * time even if `visibilitychange`, `pageshow`, and `online` fire back-to-back.
 */
export function resumeRemoteSession(): Promise<boolean> {
  const link = state.link;
  if (!link || !state.active) return Promise.resolve(false);
  if (resumeInFlight) return resumeInFlight;
  const current = link.resume().finally(() => {
    if (resumeInFlight === current) resumeInFlight = undefined;
  });
  resumeInFlight = current;
  return current;
}

/**
 * Wires global lifecycle listeners (`visibilitychange`, `pageshow`, `online`) so returning from a
 * locked phone screen or switching networks probes and resumes the channel automatically.
 */
export function attachRemoteLifecycle(targets?: {
  doc?: Pick<
    Document,
    "visibilityState" | "addEventListener" | "removeEventListener"
  >;
  win?: Pick<Window, "addEventListener" | "removeEventListener">;
}): () => void {
  const doc =
    targets?.doc ?? (typeof document !== "undefined" ? document : undefined);
  const win =
    targets?.win ?? (typeof window !== "undefined" ? window : undefined);

  const onVisibility = () => {
    if (doc?.visibilityState === "visible") {
      void resumeRemoteSession();
    }
  };
  const onPageShow = () => {
    void resumeRemoteSession();
  };
  const onOnline = () => {
    void resumeRemoteSession();
  };

  doc?.addEventListener("visibilitychange", onVisibility);
  win?.addEventListener("pageshow", onPageShow);
  win?.addEventListener("online", onOnline);

  return () => {
    doc?.removeEventListener("visibilitychange", onVisibility);
    win?.removeEventListener("pageshow", onPageShow);
    win?.removeEventListener("online", onOnline);
  };
}
