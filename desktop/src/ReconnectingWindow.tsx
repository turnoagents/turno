import { useCallback, useEffect, useState } from "react";
import { boundary } from "./tauri-boundary";

/**
 * Phase emitted by the native shell while waiting for the app page to load (#677 / #719).
 *
 * - `reconnecting`: first 30 s of an outage (automatic retries in progress).
 * - `failed`: 30 s or more without an answer (automatic retries continue; user can retry now).
 */
export type AppPagePhase = "reconnecting" | "failed";

/** Snapshot emitted on `app-page:status` and returned by `reconnecting_status`. */
export type AppPageStatus = {
  seq: number;
  phase: AppPagePhase;
  retryInSecs?: number;
  lastAttemptSecs?: number;
  detail?: string;
};

/** The setup page's fragment that the native side opens while retrying the app page. */
const RECONNECTING_HASH = "#reconnecting";

export function isReconnectingPage(hash: string): boolean {
  return hash === RECONNECTING_HASH;
}

const INITIAL_STATUS: AppPageStatus = {
  seq: 0,
  phase: "reconnecting",
  retryInSecs: 8,
  lastAttemptSecs: 0,
};

/**
 * Live reconnection phase from the native shell.
 *
 * Keeps the highest `seq` so out-of-order events never revert a newer state. When `catchUp` is
 * true, asks `reconnecting_status` once the listener is attached so a phase emitted before mount
 * is not missed.
 */
export function useAppPageStatus(catchUp: boolean): AppPageStatus {
  const [status, setStatus] = useState<AppPageStatus>(INITIAL_STATUS);

  useEffect(() => {
    let active = true;
    const keep = (next: AppPageStatus | null | undefined) => {
      if (!active || !next) return;
      setStatus((current) => (next.seq > current.seq ? next : current));
    };

    const stop = boundary().listen<AppPageStatus>("app-page:status", keep);
    if (catchUp) {
      stop
        .then(() =>
          boundary().invoke<AppPageStatus | null>("reconnecting_status"),
        )
        .then(keep)
        .catch(() => {});
    }

    return () => {
      active = false;
      stop.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [catchUp]);

  return status;
}

/** Turno symbol (Iris face, 72x72, exact geometry from siteFaces.ts / Figma 188:323172). */
function TurnoSymbol72() {
  return (
    <svg
      className="v2-reconnect-symbol"
      viewBox="-4 -4 72 72"
      width="72"
      height="72"
      aria-hidden="true"
      overflow="visible"
    >
      <circle cx="32" cy="32" r="32" fill="#6fb0ee" />
      <g transform="translate(20 23) scale(-0.886 0.886)">
        <path
          d="M-4.2 -6.8 Q0 -8.5 4.2 -6.8"
          fill="none"
          stroke="#14111f"
          strokeLinecap="round"
          strokeWidth="2.4"
        />
      </g>
      <g transform="translate(33 23) scale(0.886 0.886)">
        <path
          d="M-4.2 -6.8 Q0 -8.5 4.2 -6.8"
          fill="none"
          stroke="#14111f"
          strokeLinecap="round"
          strokeWidth="2.4"
        />
      </g>
      <g
        transform="translate(7 8)"
        fill="none"
        stroke="#14111f"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="4.4"
      >
        <path d="M19.5 25 V35 C19.5 42 24 46.5 31 46.5 C37.5 46.5 42 43.5 45.5 38.5" />
        <path d="M12 27.5 H27" />
      </g>
      <g transform="translate(20 23)">
        <ellipse rx="5.05" ry="5.76" fill="#ffffff" />
        <circle r="3.35" fill="#14111f" />
        <circle cx="1.3" cy="-1.3" r="1.07" fill="#ffffff" />
      </g>
      <g transform="translate(33 23)">
        <ellipse rx="5.05" ry="5.76" fill="#ffffff" />
        <circle r="3.35" fill="#14111f" />
        <circle cx="1.3" cy="-1.3" r="1.07" fill="#ffffff" />
      </g>
    </svg>
  );
}

const RECONNECTING_CSS = `
.v2-reconnect-screen {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #f9f9f9;
  font-family: "Inter", "Inter Variable", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased;
  --v2-strong: #1b1b1b;
  --v2-muted: #6b6b6b;
  --v2-faint: #8a8a8a;
  --v2-text: #333641;
  --v2-border: #e7e7e7;
  --v2-btn-bg: #242424;
  --v2-btn-fg: #ffffff;
}
@media (prefers-color-scheme: dark) {
  .v2-reconnect-screen {
    background: #0e0e0e;
    --v2-strong: #f1f1f0;
    --v2-muted: #a4a4a4;
    --v2-faint: #7d7d7d;
    --v2-text: #b2b5c1;
    --v2-border: #2c2c2c;
    --v2-btn-bg: #c5c5c5;
    --v2-btn-fg: #1b1b1b;
  }
}
html.dark .v2-reconnect-screen,
[data-theme="dark"] .v2-reconnect-screen {
  background: #0e0e0e;
  --v2-strong: #f1f1f0;
  --v2-muted: #a4a4a4;
  --v2-faint: #7d7d7d;
  --v2-text: #b2b5c1;
  --v2-border: #2c2c2c;
  --v2-btn-bg: #c5c5c5;
  --v2-btn-fg: #1b1b1b;
}
.v2-reconnect-col {
  width: min(420px, calc(100vw - 64px));
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
}
.v2-reconnect-symbol {
  width: 72px;
  height: 72px;
  display: block;
}
.v2-reconnect-copy {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}
.v2-reconnect-title {
  margin: 0;
  font-size: 22px;
  font-weight: 600;
  line-height: 27px;
  letter-spacing: normal;
  text-wrap: initial;
  color: var(--v2-strong);
  text-align: center;
}
.v2-reconnect-body {
  margin: 0;
  width: 100%;
  font-size: 14px;
  font-weight: 400;
  line-height: 20px;
  color: var(--v2-muted);
  text-align: center;
}
.v2-reconnect-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.v2-reconnect-btn {
  height: 32px;
  min-height: 0;
  padding: 0 12px;
  border-radius: 8px;
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 16px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  white-space: nowrap;
}
.v2-reconnect-btn-primary {
  border: none;
  background: var(--v2-btn-bg);
  color: var(--v2-btn-fg);
}
.v2-reconnect-btn-secondary {
  border: 1px solid var(--v2-border);
  background: transparent;
  color: var(--v2-text);
}
.v2-reconnect-foot {
  margin: 0;
  font-size: 12px;
  font-weight: 400;
  line-height: 15px;
  color: var(--v2-faint);
  text-align: center;
}
.v2-reconnect-details {
  margin: 0;
  padding: 8px 12px;
  width: 100%;
  box-sizing: border-box;
  border-radius: 8px;
  border: 1px solid var(--v2-border);
  font-size: 12px;
  line-height: 16px;
  color: var(--v2-muted);
  word-break: break-word;
  text-align: left;
}
`;

/**
 * Presentational view for `#reconnecting` (Figma v2: 3a 188:323170 & 3b 188:323198).
 */
export function ReconnectingView({
  phase,
  onRetry,
  retrying = false,
  retryInSecs = 8,
  lastAttemptSecs = 4,
  detail,
}: {
  phase: AppPagePhase;
  onRetry: () => void;
  retrying?: boolean;
  retryInSecs?: number;
  lastAttemptSecs?: number;
  detail?: string;
}) {
  const [showDetails, setShowDetails] = useState(false);

  return (
    <main
      className="v2-reconnect-screen"
      data-phase={phase}
      role={phase === "failed" ? "alert" : "status"}
      aria-live="polite"
    >
      <style>{RECONNECTING_CSS}</style>
      <div className="v2-reconnect-col">
        <TurnoSymbol72 />
        <div className="v2-reconnect-copy">
          <h1 className="v2-reconnect-title">
            {phase === "reconnecting"
              ? "Reconnecting to Turno…"
              : "Couldn't open Turno"}
          </h1>
          <p className="v2-reconnect-body">
            {phase === "reconnecting"
              ? `The server is slow to respond. Trying again in ${Math.max(1, retryInSecs)} s.`
              : "The computer running Turno didn't respond. Check that it's on and connected to the internet."}
          </p>
        </div>
        <div className="v2-reconnect-actions">
          <button
            type="button"
            className="v2-reconnect-btn v2-reconnect-btn-primary"
            onClick={onRetry}
            disabled={retrying}
          >
            {phase === "reconnecting" ? "Try now" : "Try again"}
          </button>
          <button
            type="button"
            className="v2-reconnect-btn v2-reconnect-btn-secondary"
            onClick={() => setShowDetails((prev) => !prev)}
          >
            View details
          </button>
        </div>
        {phase === "failed" ? (
          <p className="v2-reconnect-foot">
            {`Retrying every 30 s · last try ${Math.max(0, lastAttemptSecs)} s ago`}
          </p>
        ) : null}
        {showDetails ? (
          <pre className="v2-reconnect-details">
            {detail || "Waiting for server response."}
          </pre>
        ) : null}
      </div>
    </main>
  );
}

/** The `#reconnecting` window route: tracks `app-page:status` and invokes `retry_app_page`. */
export function ReconnectingWindow() {
  const status = useAppPageStatus(true);
  const [retrying, setRetrying] = useState(false);
  const [elapsedSinceEvent, setElapsedSinceEvent] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: every new native status starts the countdown over.
  useEffect(() => {
    setElapsedSinceEvent(0);
    const timer = window.setInterval(() => {
      setElapsedSinceEvent((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [status.seq]);

  const handleRetry = useCallback(() => {
    if (retrying) return;
    setRetrying(true);
    boundary()
      .invoke<void>("retry_app_page")
      .catch(() => {})
      .finally(() => setRetrying(false));
  }, [retrying]);

  const retryInSecs = Math.max(
    1,
    (status.retryInSecs ?? 8) - elapsedSinceEvent,
  );
  const lastAttemptSecs = (status.lastAttemptSecs ?? 0) + elapsedSinceEvent;

  return (
    <ReconnectingView
      phase={status.phase}
      onRetry={handleRetry}
      retrying={retrying}
      retryInSecs={retryInSecs}
      lastAttemptSecs={lastAttemptSecs}
      detail={status.detail}
    />
  );
}
