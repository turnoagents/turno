import { useCallback, useEffect, useRef, useState } from "react";
import { translate, useDesktopLocale } from "./i18n";
import {
  asProblem,
  leftoverContainers,
  leftoverVolumes,
  type Problem,
} from "./Problem";
import type { Progress } from "./SetupProgress";
import { StartFresh } from "./StartFresh";
import { COLORS, mountFace } from "./siteFaces";
import { boundary } from "./tauri-boundary";

/**
 * The beta desktop's setup sequence (Figma v2 #719):
 * - 1a (`installing`): first-time installation with 6 real steps and real byte progress bar.
 * - 1b (`updating`): version update with 3 real steps and real byte progress bar.
 * - 1c (`starting`): already installed, services stopped ("Starting Turno…").
 * - 1d (`problem`): failed step highlighted in danger with Try again and Copy logs.
 *
 * No invented progress: steps advance only on real `setup:progress` events, the bar renders only
 * when `downloads.size > 0`, and remaining time renders only when `downloads.bytesPerSecond > 0`.
 */
let autoStarted = false;

export type SetupMode = "installing" | "updating" | "starting" | "machine";

/**
 * Turno's machine, first opening on this computer (#653 M4, Figma 226:27877 E–F): its files are
 * already here, so three steps and no download. Every opening after that is 1c "Starting Turno…".
 */
export const MACHINE_STEPS: ReadonlyArray<{ key: string; label: string }> = [
  { key: "vm-check", label: "Checking the Turno files" },
  { key: "vm-disk", label: "Preparing the disk for Turno" },
  { key: "services", label: "Starting Turno" },
];

export function machineStepIndex(phase: string): number {
  if (AFTER_LAST_STEP.has(phase)) return MACHINE_STEPS.length;
  return Math.max(
    0,
    MACHINE_STEPS.findIndex((step) => step.key === phase),
  );
}

const GIB = 1024 * 1024 * 1024;

/** "Turno needs 2 GB free; this computer has 1.4 GB.", from the native `need:… free:…` detail. */
export function diskSpaceSaid(problem: Problem): string | null {
  if (problem.kind !== "disk-space") return null;
  const need = /need:(\d+)/.exec(problem.detail ?? "");
  const free = /free:(\d+)/.exec(problem.detail ?? "");
  if (!need || !free) return null;
  const gb = (bytes: number) => {
    const value = bytes / GIB;
    return Number.isInteger(value) ? `${value}` : value.toFixed(1);
  };
  return `Turno needs ${gb(Number(need[1]))} GB free; this computer has ${gb(Number(free[1]))} GB. Free up space, then try again.`;
}

export const SETUP_STEPS: ReadonlyArray<{
  key: string;
  label: string;
  says: string;
  eta: string;
}> = [
  {
    key: "engine",
    label: "Checking this computer",
    says: "Checking whether this computer has everything Turno needs.",
    eta: "",
  },
  {
    key: "preflight",
    label: "Preparing the installation",
    says: "Getting the installation ready to change.",
    eta: "",
  },
  {
    key: "deployment",
    label: "Downloading Turno",
    says: "Fetching Turno. The first time takes a little longer.",
    eta: "",
  },
  {
    key: "images",
    label: "Downloading agent components",
    says: "Bringing the parts your agents work with.",
    eta: "",
  },
  {
    key: "env",
    label: "Saving your preferences",
    says: "Saving your preferences on this computer.",
    eta: "",
  },
  {
    key: "services",
    label: "Starting services",
    says: "Waking your agents up. Almost there.",
    eta: "",
  },
];

export const UPDATE_STEPS: ReadonlyArray<{
  key: string;
  label: string;
}> = [
  { key: "images", label: "Downloading the new version" },
  { key: "release", label: "Switching versions" },
  { key: "services", label: "Starting services" },
];

const AFTER_LAST_STEP = new Set(["installation", "answering", "open"]);

export const DETAIL_LABELS: Record<string, string> = {
  "OpenBot is already installed.": "OpenBot is already installed.",
  "Turno is ready.": "Turno is ready.",
  "Checking the software OpenBot needs.":
    "Checking the software OpenBot needs.",
  "Conferindo o que o Turno precisa.": "Conferindo o que o Turno precisa.",
  "Checking that the software OpenBot runs on is ready.":
    "Checking that the software OpenBot runs on is ready.",
  "Preparing this computer to run Turno.":
    "Preparing this computer to run Turno.",
  "This computer is ready to run Turno.":
    "This computer is ready to run Turno.",
  "Starting the software OpenBot runs on.":
    "Starting the software OpenBot runs on.",
  "The software OpenBot runs on is ready.":
    "The software OpenBot runs on is ready.",
  "Downloading the software OpenBot runs on.":
    "Downloading the software OpenBot runs on.",
  "Installing the software OpenBot runs on.":
    "Installing the software OpenBot runs on.",
  "Downloading Turno.": "Downloading Turno.",
  "Turno is downloaded.": "Turno is downloaded.",
  "Saving your settings.": "Saving your settings.",
  "Your settings are saved.": "Your settings are saved.",
  "Starting Turno's services.": "Starting Turno's services.",
  "Turno's services are running.": "Turno's services are running.",
  "Finishing the installation.": "Finishing the installation.",
  "Turno is installed.": "Turno is installed.",
  "Waiting for Turno to respond.": "Waiting for Turno to respond.",
  "Opening Turno.": "Opening Turno.",
  "Stopping Turno.": "Stopping Turno.",
  "Working on it.": "Working on it.",
  "Done.": "Done.",
  "This part stopped. What happened is said below.":
    "This part stopped. What happened is said below.",
};

export function currentStepIndex(phase: string): number {
  if (phase === "") return 0;
  if (AFTER_LAST_STEP.has(phase)) return SETUP_STEPS.length;
  return SETUP_STEPS.findIndex((step) => step.key === phase);
}

export function updateStepIndex(phase: string): number {
  if (phase === "" || phase === "deployment" || phase === "images") return 0;
  if (phase === "release" || phase === "preflight" || phase === "env") return 1;
  if (phase === "services") return 2;
  if (AFTER_LAST_STEP.has(phase)) return UPDATE_STEPS.length;
  return 0;
}

export function detailText(detail: string): string {
  const known = DETAIL_LABELS[detail];
  if (known === undefined) return "";
  return translate(known).replace(/OpenBot/g, "Turno");
}

/** The percentage of a download that is known, or null when the size is not known yet. */
export function downloadPercent(progress: Progress | null): number | null {
  const downloads = progress?.downloads;
  if (!downloads?.size || downloads.size <= 0) return null;
  return Math.min(100, Math.round((downloads.bytes / downloads.size) * 100));
}

function formatVolumePair(
  bytes: number,
  size: number,
  locale: "pt-BR" | "en",
): string {
  const gb = 1024 * 1024 * 1024;
  const mb = 1024 * 1024;
  const fmt = (n: number, decimals: number) => {
    const raw = n.toFixed(decimals);
    return locale === "pt-BR" ? raw.replace(".", ",") : raw;
  };
  if (size >= gb) {
    return `${fmt(bytes / gb, 1)} of ${fmt(size / gb, 1)} GB`;
  }
  return `${Math.round(bytes / mb)} of ${Math.round(size / mb)} MB`;
}

function formatMeasuredEta(
  bytes: number,
  size: number,
  bytesPerSecond: number | undefined,
): string | null {
  if (!bytesPerSecond || bytesPerSecond <= 0 || size <= bytes) return null;
  const remainingSecs = Math.ceil((size - bytes) / bytesPerSecond);
  if (remainingSecs < 60) return `${remainingSecs} s`;
  const mins = Math.max(1, Math.round(remainingSecs / 60));
  return `about ${mins} min`;
}

/**
 * The four Iris agents from Figma v2 (`187:10383`):
 * hexagon (orange), cloud (mint), circle + glasses (orange), circle + envelope (pink).
 */
const V2_CREW = [
  { head: "hexagon", disc: COLORS.orange, accessory: "none" },
  { head: "cloud", disc: COLORS.mint, accessory: "none" },
  { head: "circle", disc: COLORS.orange, accessory: "glasses" },
  { head: "circle", disc: COLORS.pink, accessory: "envelope" },
] as const;

export function MascotStage({
  size = 56,
}: {
  failed?: boolean;
  step?: number;
  done?: boolean;
  size?: 56 | 48;
}) {
  const refs = useRef<Array<HTMLDivElement | null>>([null, null, null, null]);

  useEffect(() => {
    const apis: Array<{ destroy(): void }> = [];
    V2_CREW.forEach((cfg, idx) => {
      const host = refs.current[idx];
      if (!host) return;
      apis.push(
        mountFace(host, {
          head: cfg.head,
          disc: cfg.disc,
          accessory: cfg.accessory,
          expression: "calm",
          opt: "B",
          gloss: 0,
          follow: false,
          intro: false,
          live: false,
        }),
      );
    });
    return () => {
      for (const api of apis) api.destroy();
    };
  }, []);

  return (
    <div aria-hidden="true" className="v2-setup-agents" data-size={size}>
      {V2_CREW.map((cfg, idx) => (
        <div
          key={`${cfg.head}-${cfg.accessory}`}
          className="v2-setup-agent"
          style={{ width: size, height: size }}
          ref={(el) => {
            refs.current[idx] = el;
          }}
        />
      ))}
    </div>
  );
}

/** Explain common connection failures without exposing a terminal error as the headline. */
export function installationProblem(error: unknown): Problem {
  const problem = asProblem(error);
  const detail = `${problem.said} ${problem.detail ?? ""}`;
  if (
    /could not resolve|name resolution|name or service not known|network is unreachable|no route to host|connection timed out|network request failed|failed to fetch/i.test(
      detail,
    )
  ) {
    return {
      ...problem,
      said: "Couldn't reach the internet. Check your connection and try again.",
    };
  }
  return problem;
}

const V2_SETUP_CSS = `
/*
 * The window still carries the old \`turno-setup\` class for the update-card rule in styles.css;
 * these resets keep the old screen's padding, column direction and flex growth from moving the v2
 * screen. Two classes, so they win over the single-class rule in the external sheet.
 */
.v2-setup.turno-setup {
  padding: 0;
  gap: 0;
  flex: none;
  flex-direction: row;
  overflow: visible;
  min-height: 0;
}
.v2-setup {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #f9f9f9;
  font-family: "Inter", "Inter Variable", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased;
  --v2-bg: #f9f9f9;
  --v2-canvas: #ffffff;
  --v2-muted-bg: #f5f5f5;
  --v2-border: #e7e7e7;
  --v2-strong: #1b1b1b;
  --v2-muted: #6b6b6b;
  --v2-faint: #8a8a8a;
  --v2-text: #333641;
  --v2-violet: #7f65e8;
  --v2-success: #3d7e75;
  --v2-danger: #a23d35;
  --v2-inverse: #ffffff;
  --v2-btn-bg: #242424;
  --v2-btn-fg: #ffffff;
}
@media (prefers-color-scheme: dark) {
  .v2-setup {
    background: #0e0e0e;
    --v2-bg: #0e0e0e;
    --v2-canvas: #171717;
    --v2-muted-bg: #212121;
    --v2-border: #2c2c2c;
    --v2-strong: #f1f1f0;
    --v2-muted: #a4a4a4;
    --v2-faint: #7d7d7d;
    --v2-text: #b2b5c1;
    --v2-violet: #7f65e8;
    --v2-success: #7bb1a8;
    --v2-danger: #e4877d;
    --v2-inverse: #1b1b1b;
    --v2-btn-bg: #c5c5c5;
    --v2-btn-fg: #1b1b1b;
  }
}
html.dark .v2-setup,
[data-theme="dark"] .v2-setup {
  background: #0e0e0e;
  --v2-bg: #0e0e0e;
  --v2-canvas: #171717;
  --v2-muted-bg: #212121;
  --v2-border: #2c2c2c;
  --v2-strong: #f1f1f0;
  --v2-muted: #a4a4a4;
  --v2-faint: #7d7d7d;
  --v2-text: #b2b5c1;
  --v2-violet: #7f65e8;
  --v2-success: #7bb1a8;
  --v2-danger: #e4877d;
  --v2-inverse: #1b1b1b;
  --v2-btn-bg: #c5c5c5;
  --v2-btn-fg: #1b1b1b;
}
.v2-setup-col {
  width: 520px;
  max-width: calc(100vw - 48px);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 20px;
}
.v2-setup-col-starting {
  width: 240px;
  gap: 16px;
}
.v2-setup-agents {
  display: flex;
  align-items: center;
  justify-content: center;
}
.v2-setup-agent {
  flex: 0 0 auto;
}
.v2-setup-agent + .v2-setup-agent {
  margin-left: -8px;
}
.v2-setup-spacer {
  width: 10px;
  height: 8px;
}
.v2-setup-head {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}
.v2-setup-title {
  margin: 0;
  font-size: 24px;
  font-weight: 600;
  line-height: 29px;
  letter-spacing: normal;
  text-wrap: initial;
  color: var(--v2-strong);
  text-align: center;
}
.v2-setup-title-sm {
  margin: 0;
  font-size: 16px;
  font-weight: 500;
  line-height: 19px;
  letter-spacing: normal;
  text-wrap: initial;
  color: var(--v2-strong);
  text-align: center;
}
.v2-setup-sub {
  margin: 0;
  width: 100%;
  font-size: 14px;
  font-weight: 400;
  line-height: 20px;
  color: var(--v2-muted);
  text-align: center;
}
.v2-setup-sub-sm {
  margin: 0;
  font-size: 12px;
  font-weight: 400;
  line-height: 15px;
  color: var(--v2-faint);
  text-align: center;
}
.v2-setup-progress {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.v2-setup-track {
  width: 100%;
  height: 6px;
  border-radius: 3px;
  background: var(--v2-muted-bg);
  overflow: hidden;
}
.v2-setup-fill {
  height: 6px;
  border-radius: 3px;
  background: var(--v2-violet);
}
.v2-setup-caption {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 400;
  line-height: 15px;
}
.v2-setup-caption-left {
  color: var(--v2-muted);
}
.v2-setup-caption-right {
  color: var(--v2-faint);
}
.v2-setup-card {
  width: 100%;
  box-sizing: border-box;
  margin: 0;
  padding: 6px 16px;
  list-style: none;
  border-radius: 12px;
  background: var(--v2-canvas);
  border: 1px solid var(--v2-border);
}
.v2-setup-row {
  height: 38px;
  box-sizing: border-box;
  padding: 10px 0;
  display: flex;
  align-items: center;
  gap: 12px;
}
.v2-setup-row + .v2-setup-row {
  border-top: 1px solid var(--v2-border);
}
.v2-setup-icon {
  width: 18px;
  height: 18px;
  flex: 0 0 18px;
  border-radius: 999px;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 600;
  line-height: 13px;
}
.v2-setup-icon[data-state="done"] {
  background: var(--v2-success);
  color: var(--v2-inverse);
}
.v2-setup-icon[data-state="current"] {
  border: 2px solid var(--v2-violet);
}
.v2-setup-icon-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--v2-violet);
}
/* The running step breathes, so a slow step never looks frozen. */
.v2-setup-icon[data-state="current"] .v2-setup-icon-dot {
  animation: v2-setup-pulse 1.4s ease-in-out infinite;
}
@keyframes v2-setup-pulse {
  0%, 100% { transform: scale(1); opacity: 1; }
  50% { transform: scale(0.55); opacity: 0.45; }
}
@media (prefers-reduced-motion: reduce) {
  .v2-setup-icon[data-state="current"] .v2-setup-icon-dot { animation: none; }
}
.v2-setup-icon[data-state="todo"] {
  border: 2px solid var(--v2-border);
}
.v2-setup-icon[data-state="failed"] {
  background: var(--v2-danger);
  color: var(--v2-inverse);
}
.v2-setup-row-label {
  flex: 1 1 auto;
  font-size: 13px;
  line-height: 16px;
  font-weight: 400;
  color: var(--v2-strong);
}
.v2-setup-row[data-state="current"] .v2-setup-row-label {
  font-weight: 500;
  color: var(--v2-strong);
}
.v2-setup-row[data-state="todo"] .v2-setup-row-label {
  color: var(--v2-faint);
}
.v2-setup-row[data-state="failed"] .v2-setup-row-label {
  font-weight: 500;
  color: var(--v2-danger);
}
.v2-setup-row-meta {
  flex: 0 0 auto;
  font-size: 12px;
  font-weight: 400;
  line-height: 15px;
  color: var(--v2-faint);
}
.v2-setup-row[data-state="failed"] .v2-setup-row-meta {
  color: var(--v2-danger);
}
/* Turno's machine (#653 M4): the title and sentence break in balanced lines, as in Figma. */
.v2-setup[data-machine] .v2-setup-title,
.v2-setup[data-machine] .v2-setup-sub {
  text-wrap: balance;
}
.v2-setup[data-machine] .v2-setup-help {
  text-wrap: initial;
}
.v2-setup-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.v2-setup-btn {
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
.v2-setup-btn-primary {
  border: none;
  background: var(--v2-btn-bg);
  color: var(--v2-btn-fg);
}
.v2-setup-btn-secondary {
  border: 1px solid var(--v2-border);
  background: transparent;
  color: var(--v2-text);
}
`;

export function PostgresSetup({
  autoStart = true,
  locale: localeProp,
  preview,
}: {
  autoStart?: boolean;
  /** The language this window is in; unset, the window's own choice is read and followed. */
  locale?: "pt-BR" | "en";
  onLocaleChange?: (locale: "pt-BR" | "en") => void;
  /** Static preview override used by tests and visual parity captures. */
  preview?: {
    mode: SetupMode;
    version?: string;
    stepIndex: number;
    stepDurations?: Record<string, string>;
    progress?: Progress | null;
    problem?: Problem | null;
  };
} = {}) {
  const [ownLocale] = useDesktopLocale();
  const locale = localeProp ?? ownLocale;
  const [mode, setMode] = useState<SetupMode | null>(preview?.mode ?? null);
  const [updateVersion, setUpdateVersion] = useState<string>(
    preview?.version ?? "",
  );
  const [busy, setBusy] = useState(Boolean(preview && !preview.problem));
  const [phase, setPhase] = useState("");
  const [progress, setProgress] = useState<Progress | null>(
    preview?.progress ?? null,
  );
  const [problem, setProblem] = useState<Problem | null>(
    preview?.problem ?? null,
  );
  const [failedPhase, setFailedPhase] = useState<number | null>(
    preview?.problem ? preview.stepIndex : null,
  );
  const [copiedLogs, setCopiedLogs] = useState(false);
  const [stepDurations, setStepDurations] = useState<Record<string, string>>(
    preview?.stepDurations ?? {},
  );

  const stepStartedAt = useRef<{ key: string; at: number } | null>(null);
  const phaseNow = useRef("");
  phaseNow.current = phase;
  const modeNow = useRef<SetupMode | null>(mode);
  modeNow.current = mode;
  const rootNow = useRef("");
  const listenersReady = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (preview) return;
    let cancelled = false;
    let receivedLiveMode = false;
    const applyMode = (
      payload: { mode?: SetupMode; version?: string } | null | undefined,
    ) => {
      if (!payload) return;
      if (
        payload.mode === "installing" ||
        payload.mode === "updating" ||
        payload.mode === "starting" ||
        payload.mode === "machine"
      ) {
        setMode(payload.mode);
      }
      if (payload.version !== undefined) {
        setUpdateVersion(payload.version ?? "");
      }
    };

    const unlistenMode = boundary().listen<{
      mode?: SetupMode;
      version?: string;
    }>("setup:mode", (payload) => {
      receivedLiveMode = true;
      applyMode(payload);
    });
    const unlistenProgress = boundary().listen<Progress>(
      "setup:progress",
      (payload) => {
        const now = Date.now();
        const prev = stepStartedAt.current;
        if (prev && prev.key !== payload.step) {
          const secs = Math.max(1, Math.round((now - prev.at) / 1000));
          setStepDurations((old) =>
            old[prev.key] ? old : { ...old, [prev.key]: `${secs} s` },
          );
          stepStartedAt.current = { key: payload.step, at: now };
        } else if (!prev) {
          stepStartedAt.current = { key: payload.step, at: now };
        }
        setPhase(payload.step);
        setProgress(payload);
      },
    );

    listenersReady.current = Promise.all([unlistenMode, unlistenProgress])
      .then(() => {})
      .catch(() => {});

    void unlistenMode
      .then(() => {
        if (cancelled) return;
        return boundary()
          .invoke<{ mode?: SetupMode; version?: string } | null>(
            "current_setup_mode",
          )
          .then((snapshot) => {
            if (!cancelled && !receivedLiveMode && snapshot) {
              applyMode(snapshot);
            }
          })
          .catch(() => {});
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      unlistenMode.then((stop) => stop()).catch(() => {});
      unlistenProgress.then((stop) => stop()).catch(() => {});
    };
  }, [preview]);

  const start = useCallback(async () => {
    setBusy(true);
    setProblem(null);
    setPhase("");
    setProgress(null);
    setFailedPhase(null);
    setStepDurations({});
    stepStartedAt.current = null;
    try {
      await listenersReady.current;
      const root = await boundary().invoke<string>("default_root");
      rootNow.current = root;
      await boundary().invoke("install_postgres", { root });
    } catch (error) {
      const failed = installationProblem(error);
      const isUpdate = modeNow.current === "updating";
      const at =
        modeNow.current === "machine"
          ? machineStepIndex(phaseNow.current)
          : failed.kind === "installation-running"
            ? isUpdate
              ? 1
              : currentStepIndex("preflight")
            : phaseNow.current === ""
              ? -1
              : isUpdate
                ? updateStepIndex(phaseNow.current)
                : currentStepIndex(phaseNow.current);
      setFailedPhase(at >= 0 ? at : null);
      setProblem(failed);
      setBusy(false);
    }
  }, []);

  const startFresh = useCallback(
    async (volumes: string[], containers: string[]) => {
      setBusy(true);
      try {
        await boundary().invoke("reset_leftover_database", {
          root: rootNow.current,
          volumes,
          containers,
          confirmed: true,
        });
      } catch (error) {
        setProblem(installationProblem(error));
        setBusy(false);
        return;
      }
      setBusy(false);
      await start();
    },
    [start],
  );

  const closeAndRetry = useCallback(async () => {
    setBusy(true);
    try {
      await boundary().invoke("stop_stack", { root: rootNow.current });
    } catch (error) {
      setProblem(installationProblem(error));
      setBusy(false);
      return;
    }
    await start();
  }, [start]);

  const copyLogs = useCallback(async () => {
    try {
      const logs = await boundary().invoke<string>("troubleshooting_logs");
      if (logs && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(logs);
      }
      setCopiedLogs(true);
      window.setTimeout(() => setCopiedLogs(false), 2000);
    } catch {
      // Clipboard or log command unavailable in headless/test environments.
    }
  }, []);

  useEffect(() => {
    if (preview || !autoStart || autoStarted) return;
    autoStarted = true;
    void start();
  }, [autoStart, preview, start]);

  const steps =
    mode === "updating"
      ? UPDATE_STEPS
      : mode === "machine"
        ? MACHINE_STEPS
        : SETUP_STEPS;
  const diskSaid = problem ? diskSpaceSaid(problem) : null;
  const reached =
    preview !== undefined
      ? preview.stepIndex
      : failedPhase !== null
        ? failedPhase
        : mode === "updating"
          ? updateStepIndex(phase)
          : mode === "machine"
            ? machineStepIndex(phase)
            : currentStepIndex(phase);
  const current =
    problem && reached >= steps.length ? steps.length - 1 : reached;
  const percent = downloadPercent(progress);
  const downloads = progress?.downloads;
  const hasRealBar =
    !problem &&
    mode !== "starting" &&
    percent !== null &&
    downloads?.size !== undefined &&
    downloads.size > 0;
  const measuredEta =
    hasRealBar && downloads?.size
      ? formatMeasuredEta(
          downloads.bytes,
          downloads.size,
          downloads.bytesPerSecond,
        )
      : null;

  const resetVolumes = leftoverVolumes(problem);
  const resetContainers = leftoverContainers(problem);

  // Neutral state before Rust announces a mode: never claim a first-time install.
  if (mode === null && !problem) {
    return (
      <main className="v2-setup turno-setup" data-mode="opening">
        <style>{V2_SETUP_CSS}</style>
        <div className="v2-setup-col v2-setup-col-starting">
          <MascotStage size={48} />
          <h1 className="v2-setup-title-sm" id="turno-setup-title">
            Opening Turno
          </h1>
          {!busy ? (
            <div className="v2-setup-actions">
              <button
                type="button"
                className="v2-setup-btn v2-setup-btn-primary"
                onClick={start}
              >
                Start Turno
              </button>
            </div>
          ) : null}
        </div>
      </main>
    );
  }

  // 1c · Ligando (already installed, services stopped, no card, no invented bar).
  if (mode === "starting" && !problem) {
    return (
      <main className="v2-setup turno-setup" data-mode="starting">
        <style>{V2_SETUP_CSS}</style>
        <div className="v2-setup-col v2-setup-col-starting">
          <MascotStage size={48} />
          <h1 className="v2-setup-title-sm" id="turno-setup-title">
            Starting Turno…
          </h1>
          <p className="v2-setup-sub-sm" role="status">
            Starting services · a few seconds
          </p>
        </div>
      </main>
    );
  }

  const activeStepLabel =
    steps[Math.max(0, Math.min(current, steps.length - 1))]?.label ?? "";

  return (
    <main
      className="v2-setup turno-setup"
      data-machine={mode === "machine" ? "" : undefined}
      data-mode={problem ? "problem" : (mode ?? "opening")}
    >
      <style>{V2_SETUP_CSS}</style>
      <div className="v2-setup-col">
        <MascotStage size={56} />
        <div className="v2-setup-spacer" aria-hidden="true" />

        <div className="v2-setup-head">
          <h1 className="v2-setup-title" id="turno-setup-title">
            {diskSaid
              ? "There isn't enough space for the Turno files"
              : problem
                ? "Installation stopped"
                : mode === "updating"
                  ? "Updating Turno"
                  : mode === "machine"
                    ? "Preparing this computer"
                    : "Setting up Turno"}
          </h1>
          <p className="v2-setup-sub" role={problem ? "alert" : "status"}>
            {problem
              ? (diskSaid ?? problem.said)
              : mode === "updating"
                ? `Version ${updateVersion || "new"}. Your agents and chats stay where they are.`
                : mode === "machine"
                  ? "The first time, Turno gets its files ready on this computer. It takes less than a minute."
                  : "First time on this computer: this takes a few minutes."}
          </p>
        </div>

        {hasRealBar && downloads?.size ? (
          <div className="v2-setup-progress">
            <div
              aria-label="Installation progress"
              aria-valuemax={100}
              aria-valuemin={0}
              aria-valuenow={percent ?? undefined}
              className="v2-setup-track turno-setup-bar"
              role="progressbar"
            >
              <div className="v2-setup-fill" style={{ width: `${percent}%` }} />
            </div>
            <div className="v2-setup-caption">
              <span className="v2-setup-caption-left">
                {`${activeStepLabel} · ${formatVolumePair(downloads.bytes, downloads.size, locale)}`}
              </span>
              {measuredEta ? (
                <span className="v2-setup-caption-right">{measuredEta}</span>
              ) : null}
            </div>
          </div>
        ) : null}

        {problem && resetVolumes.length > 0 ? (
          <StartFresh
            busy={busy}
            containers={resetContainers}
            database={Boolean(problem.database_reset)}
            databaseVolume={problem.database_reset ?? undefined}
            onStartFresh={startFresh}
            onRetry={
              problem.kind === "installation-running" ? undefined : start
            }
            problem={problem}
            volumes={resetVolumes}
          />
        ) : (
          <ol className="v2-setup-card" aria-label="Installation steps">
            {steps.map((step, index) => {
              const state =
                problem && index === current
                  ? "failed"
                  : index < current
                    ? "done"
                    : index === current
                      ? "current"
                      : "todo";
              const meta =
                state === "done"
                  ? (stepDurations[step.key] ?? "")
                  : state === "failed"
                    ? diskSaid
                      ? "not enough space"
                      : percent !== null
                        ? `stopped at ${percent}%`
                        : "Stopped"
                    : state === "current" && percent !== null
                      ? `${percent}%`
                      : "";
              return (
                <li
                  aria-current={
                    state === "current" || state === "failed"
                      ? "step"
                      : undefined
                  }
                  className="v2-setup-row"
                  data-state={state}
                  key={step.key}
                >
                  <span
                    className="v2-setup-icon"
                    data-state={state}
                    aria-hidden="true"
                  >
                    {state === "done" ? (
                      "✓"
                    ) : state === "failed" ? (
                      "!"
                    ) : state === "current" ? (
                      <span className="v2-setup-icon-dot" />
                    ) : null}
                  </span>
                  <span className="v2-setup-row-label">{step.label}</span>
                  <span className="v2-setup-row-meta">{meta}</span>
                </li>
              );
            })}
          </ol>
        )}

        {mode === "machine" && !problem ? (
          <p className="v2-setup-sub v2-setup-help">
            This only happens the first time. Turno opens by itself when it's
            ready.
          </p>
        ) : null}

        {problem && resetVolumes.length === 0 ? (
          <div className="v2-setup-actions">
            {problem.kind === "installation-running" ? (
              <button
                type="button"
                className="v2-setup-btn v2-setup-btn-primary"
                onClick={closeAndRetry}
                disabled={busy}
              >
                Close Turno and try again
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="v2-setup-btn v2-setup-btn-primary"
                  onClick={start}
                  disabled={busy}
                >
                  Try again
                </button>
                {diskSaid ? (
                  <button
                    type="button"
                    className="v2-setup-btn v2-setup-btn-secondary"
                    onClick={() =>
                      void boundary()
                        .invoke("open_storage_settings")
                        .catch(() => {})
                    }
                  >
                    Open storage settings
                  </button>
                ) : (
                  <button
                    type="button"
                    className="v2-setup-btn v2-setup-btn-secondary"
                    onClick={() => void copyLogs()}
                  >
                    {copiedLogs ? "Copied" : "Copy logs"}
                  </button>
                )}
              </>
            )}
          </div>
        ) : !busy && !problem ? (
          <div className="v2-setup-actions">
            <button
              type="button"
              className="v2-setup-btn v2-setup-btn-primary"
              onClick={start}
            >
              Start Turno
            </button>
          </div>
        ) : null}
      </div>
    </main>
  );
}
