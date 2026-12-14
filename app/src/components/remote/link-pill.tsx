/**
 * The connection pill over a conversation on the phone (Iris, 27/11).
 *
 * It floats over the conversation and never pushes it: the person is reading, and where the bytes
 * come from is useful only when it changes or when something is wrong. `direct` and `relay` say so
 * once and then leave only the dot; everything that needs a decision keeps a chevron and can be
 * tapped.
 *
 * The words are the contract's, not the transport's: "computer asleep" is the supervisor paused,
 * "Update Turno" is `update_required`, and "device disconnected" is a revoked or refused device —
 * which is the one that asks the person to request access again.
 */
import {
  IconAlertTriangle,
  IconChevronDown,
  IconLoader2,
} from "@tabler/icons-react";
import { QueryClientContext } from "@tanstack/react-query";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { clearRemoteOfflineData } from "@/lib/remote/offline-cache";
import { drainRemoteOutbox } from "@/lib/remote/outbox-drainer";
import type { LinkState } from "@/lib/remote/route";
import {
  attachRemoteLifecycle,
  clearRemoteSession,
  resumeRemoteSession,
  useRemoteSession,
} from "@/lib/remote/session";
import { cn } from "@/lib/utils";

export type PillState =
  | "connecting"
  | "direct"
  | "relay"
  | "asleep"
  | "incompatible"
  | "two-factor"
  | "disconnected";

/** What the link's own state means for the pill. */
export function pillStateOf(state: LinkState, reason?: string): PillState {
  if (reason === "revoked" || reason === "replaced") {
    return "disconnected";
  }
  switch (state) {
    case "direct":
      return "direct";
    case "relay":
      return "relay";
    case "pending":
    case "connecting":
      return "connecting";
    case "asleep":
    case "paused":
      return "asleep";
    case "identity-changed":
    case "refused":
      return "disconnected";
    case "two-factor":
      // The account, not the computer: saying "device disconnected" here would send the person to
      // the wrong place, and turning 2FA on is the one thing that fixes it.
      return "two-factor";
    case "error":
      return reason === "update_required" || reason === "too-old"
        ? "incompatible"
        : "disconnected";
    default:
      return "connecting";
  }
}

const LABEL: Record<PillState, string> = {
  connecting: "Connecting…",
  direct: "Direct",
  relay: "Via relay",
  asleep: "Computer asleep",
  incompatible: "Update Turno",
  "two-factor": "Turn on 2-step verification",
  disconnected: "Device disconnected",
};

const TONE: Record<PillState, string> = {
  connecting: "border-border bg-card text-muted-foreground",
  direct: "border-border bg-card text-foreground",
  relay: "border-border bg-card text-foreground",
  asleep: "border-border bg-muted text-foreground",
  incompatible: "border-border bg-muted text-foreground",
  "two-factor": "border-border bg-muted text-foreground",
  disconnected: "border-destructive/30 bg-destructive/5 text-destructive",
};

/**
 * The dot's colour, from the theme's own tokens: success for a direct path, the muted foreground for
 * the relay (it works, it may be slower), the warning colour for anything the person must act on.
 * No literal colours: a palette change must reach this pill too.
 */
const DOT: Record<PillState, string> = {
  connecting: "bg-muted-foreground/50",
  direct: "bg-[var(--success)]",
  relay: "bg-muted-foreground",
  asleep: "bg-[var(--warning,var(--muted-foreground))]",
  incompatible: "bg-muted-foreground",
  "two-factor": "bg-muted-foreground",
  disconnected: "bg-destructive",
};

/**
 * How long "direct" and "via relay" stay written before only the dot is left.
 *
 * Four seconds is Iris's number: long enough to be read, short enough not to sit on the answer.
 */
export const SETTLED_FOR_MS = 4_000;

export function LinkPill({
  state,
  reason,
  onAct,
  settledForMs = SETTLED_FOR_MS,
}: {
  state: LinkState;
  reason?: string;
  /** Tapping a pill that has a chevron. */
  onAct?: () => void;
  settledForMs?: number;
}) {
  const { t } = useTranslation();
  const pill = pillStateOf(state, reason);
  const settled = pill === "direct" || pill === "relay";
  const [quiet, setQuiet] = React.useState(false);

  React.useEffect(() => {
    if (!settled) {
      setQuiet(false);
      return;
    }
    const timer = setTimeout(() => setQuiet(true), settledForMs);
    return () => clearTimeout(timer);
  }, [settled, settledForMs]);

  const actionable =
    pill === "asleep" || pill === "incompatible" || pill === "disconnected";

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "pointer-events-auto inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5",
        "text-[12px] leading-4 font-medium shadow-xs backdrop-blur",
        TONE[pill],
      )}
    >
      {pill === "connecting" ? (
        <IconLoader2 aria-hidden className="size-3.5 animate-spin" />
      ) : actionable ? (
        <IconAlertTriangle aria-hidden className="size-3.5" />
      ) : (
        <span aria-hidden className={cn("size-1.5 rounded-full", DOT[pill])} />
      )}
      {!quiet ? <span>{t(LABEL[pill])}</span> : null}
      {actionable && onAct ? (
        <button
          type="button"
          aria-label={t("What to do")}
          className="ml-0.5 -mr-1 inline-flex size-5 items-center justify-center rounded-full"
          onClick={onAct}
        >
          <IconChevronDown aria-hidden className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

/** Whether the current remote link state requires reopening phone access rather than reconnecting. */
function shouldReopenRemoteAccess(state: LinkState, reason?: string): boolean {
  return (
    state === "refused" ||
    state === "identity-changed" ||
    reason === "revoked" ||
    reason === "replaced"
  );
}

/**
 * Floating connection pill and lifecycle watcher for remote mode.
 *
 * Renders nothing outside remote mode (desktop or standard web). When active, attaches the global
 * `visibilitychange`, `pageshow`, and `online` listeners to probe/resume the channel, and wires
 * `LinkPill`'s action to either reconnect or reopen phone access when revoked/disconnected.
 */
export function RemoteLinkStatus({
  onReopen,
}: {
  onReopen: () => void | Promise<void>;
}) {
  const session = useRemoteSession();
  const queryClient = React.useContext(QueryClientContext) ?? undefined;

  React.useEffect(() => {
    if (!session.active) return;
    return attachRemoteLifecycle();
  }, [session.active]);

  React.useEffect(() => {
    if (!session.active) return;
    const state = session.snapshot?.state;
    if (
      (state === "direct" || state === "relay") &&
      session.computerId &&
      session.userId
    ) {
      void drainRemoteOutbox(queryClient);
    }
  }, [
    queryClient,
    session.active,
    session.computerId,
    session.snapshot?.state,
    session.userId,
  ]);

  const handleAct = React.useCallback(() => {
    const snapshot = session.snapshot;
    if (!snapshot) return;
    if (shouldReopenRemoteAccess(snapshot.state, snapshot.reason)) {
      if (snapshot.reason === "revoked") {
        void clearRemoteOfflineData();
      }
      clearRemoteSession();
      void onReopen();
      return;
    }
    void resumeRemoteSession();
  }, [onReopen, session.snapshot]);

  if (!session.active || !session.snapshot) return null;

  return (
    <div className="pointer-events-none fixed top-2.5 right-3 z-50 flex justify-end">
      <LinkPill
        state={session.snapshot.state}
        reason={session.snapshot.reason}
        onAct={handleAct}
      />
    </div>
  );
}

/** The one thing remote mode never offers: a voice call, which cannot cross the channel. */
export function VoiceUnavailableNotice() {
  const { t } = useTranslation();
  return (
    <p className="text-[12px] leading-4 text-muted-foreground">
      {t(
        "Voice calls are not available in remote mode. Everything else works.",
      )}
    </p>
  );
}
