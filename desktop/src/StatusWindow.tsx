import { useCallback, useEffect, useRef, useState } from "react";
import { type LocalReadiness, runLocalEval } from "./localEvalCli";
import { RECOMMENDED_ENGINE_MEMORY_MIB } from "./localReadiness";
import {
  SETUP_TROUBLESHOOTING,
  TroubleshootingLogs,
  type TroubleshootingText,
} from "./Problem";
import { type PartGroup, partLabel } from "./partNames";
import { StatusLine } from "./SetupProgress";
import { boundary } from "./tauri-boundary";

/** The Status window is the setup page at this hash, in a window of its own. */
export const STATUS_HASH = "#status";

/**
 * Said by the native side when this window comes on screen (`true`) and when it leaves it, closed
 * to the tray or minimized (`false`). On Windows the page is not told so by the webview: a window
 * closed to the tray kept reading, and one shown again was not told it is visible.
 *
 * Ported from CopilotKit/OpenBot, #2663 (MIT).
 */
export const STATUS_SHOWN_EVENT = "status:shown";

/**
 * How often the window reads while it shows. Each read measures every part's memory, which starts
 * the engine's `stats`; starts, stops and updates are told to the window as they finish, so the
 * rows do not wait for this.
 *
 * Ported from CopilotKit/OpenBot, #2663 (MIT).
 */
export const READ_EVERY_MS = 30_000;

export function isStatusPage(hash: string): boolean {
  return hash === STATUS_HASH;
}

type Part = { name: string; memoryBytes: number | null };

/** `DesktopStatus` from the native side. */
export type DesktopStatus = {
  openbotRunning: boolean;
  openbotHeld: boolean;
  processes: Part[];
  containers: Part[];
  intelligenceStack: string | null;
  intelligenceContainers: Part[];
  engine: "docker" | "podman" | null;
  /** The VM's own state when `TURNO_RUNTIME=vm` selected it (#491 M3). */
  vmState?: "running" | "starting" | "stopped" | null;
  /** The Status window's disk warning for the volume holding the VM disk. */
  vmDiskFull?: boolean;
  /** Why the VM watchdog gave up, when it did. */
  vmError?: string | null;
  /** The engine's memory total in MiB, when the native side could read it. */
  engineMemoryMib?: number | null;
  root: string;
  appPort: number | null;
  version: string;
  build: string;
  /** The commit and branch the build came from; copied in the diagnostics, never drawn. */
  buildCommit?: string | null;
  buildBranch?: string | null;
  /** Where this app writes its log file. */
  logFolder?: string | null;
};

/** "1,2 GB", "340 MB": decimal, as macOS reports memory and disk. */
export function formatBytes(bytes: number): string {
  /*
   * THE DECIMAL POINT FOLLOWS THE WINDOW'S LANGUAGE (#445, Atlas's review, point 3). It was always
   * "pt-BR", so an English window read "2,5 GB" — the one Portuguese thing left on an English screen.
   * The document's own `lang` is what the window has already set for itself.
   */
  const language =
    typeof document === "undefined" ? "pt-BR" : document.documentElement.lang;
  const number = (value: number) =>
    value.toLocaleString(language || "pt-BR", { maximumFractionDigits: 1 });
  if (bytes >= 1e9) return `${number(bytes / 1e9)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

/** What a list of parts uses together, or null when none of them could be measured. */
export function totalMemory(parts: Part[]): number | null {
  const measured = parts.filter((part) => part.memoryBytes !== null);
  if (measured.length === 0) return null;
  return measured.reduce((sum, part) => sum + (part.memoryBytes ?? 0), 0);
}

const READINESS_SAID: Record<LocalReadiness, string> = {
  ready: "Ready",
  starting: "Starting",
  stopped: "Stopped",
  degraded: "Not working in full",
  unknown: "Running",
};

const VM_STATE_SAID = {
  running: "Turno machine: running",
  starting: "Turno machine: starting",
  stopped: "Turno machine: stopped",
} as const;

/**
 * The part of Turno a container is, from the name the shared table gives it.
 *
 * THE WORDS ARE THE TABLE'S OWN (#445). It used to carry a Portuguese map beside the table, so the
 * window could only ever speak Portuguese. The table's labels are English, and the window's
 * catalogue translates them on the way to the DOM, which is what lets the same screen speak both.
 * A label the catalogue does not know shows as the table wrote it, rather than disappearing.
 */
function partSaid(name: string, group: PartGroup): string {
  return partLabel(name, group);
}

/**
 * TWO PARTS THAT READ THE SAME (#445, Atlas's review, point 7).
 *
 * The table answers by kind, so the server process and its container both read "Turno service" and
 * the window showed the same row twice with no way to tell which was which. A label that two rows
 * share is said with the part's own name beside it, which is the only thing that tells them apart.
 */
function partSaidAmong(
  name: string,
  group: PartGroup,
  all: readonly Part[],
): string {
  const said = partSaid(name, group);
  const shared =
    all.filter((part) => partSaid(part.name, group) === said).length > 1;
  return shared ? `${said} (${name})` : said;
}

const ENGINE_SAID = {
  docker: "Container engine",
  podman: "Podman",
} as const;

/** Everything a support person needs, and nothing secret: no keys, tokens or addresses with them. */
export function diagnostics(
  status: DesktopStatus,
  readiness: LocalReadiness | null,
): string {
  const parts = (list: Part[]) =>
    list.length === 0
      ? "none"
      : list
          .map(
            (part) =>
              `${part.name} ${part.memoryBytes === null ? "?" : formatBytes(part.memoryBytes)}`,
          )
          .join(", ");
  return [
    `Turno Desktop ${status.version} (${status.build})`,
    `Commit: ${status.buildCommit ?? "unknown"}`,
    `Branch: ${status.buildBranch || "unknown"}`,
    `Installed at ${status.root}${status.appPort ? `, app on port ${status.appPort}` : ""}`,
    `Container engine: ${status.engine ?? "not answering"}`,
    `Turno: ${status.openbotRunning ? "running" : "stopped"}`,
    `  processes: ${parts(status.processes)}`,
    `  containers: ${parts(status.containers)}`,
    status.intelligenceStack
      ? `Back end: ${status.intelligenceStack}, ${readiness ?? "not checked"}`
      : "Back end: not on this computer",
    ...(status.intelligenceStack
      ? [`  containers: ${parts(status.intelligenceContainers)}`]
      : []),
  ].join("\n");
}

type Busy =
  | "openbot-restart"
  | "openbot-stop"
  | "intelligence-restart"
  | "intelligence-stop"
  | "intelligence-start";

const BUSY_SAID: Record<Busy, string> = {
  "openbot-restart": "Restarting Turno…",
  "openbot-stop": "Stopping Turno…",
  "intelligence-restart": "Restarting the back end…",
  "intelligence-stop": "Stopping the back end…",
  "intelligence-start": "Starting the back end…",
};

/** The troubleshooting block's words, so the Status window is Portuguese throughout. */
/**
 * The troubleshooting block's words. They are the setup's own (`Problem.tsx` `SETUP_TROUBLESHOOTING`),
 * so the two windows say the same thing in the same language: English here, translated by the
 * catalogue on the way to the DOM, which is what makes this window speak both (#445).
 */
const TROUBLESHOOTING: TroubleshootingText = SETUP_TROUBLESHOOTING;

/**
 * What Turno is running, what each part costs, and Restart and Stop for each.
 *
 * Memory is read every few seconds while the window shows; it is Docker's figure per container,
 * OpenBot's own server and worker among them. Intelligence's readiness is the CLI's, asked only on
 * opening, on Refresh and after an action here: the main window's own Intelligence calls take the
 * same lock, and a status window polling it would make them fail as busy.
 *
 * The window's whole content, not a card in it (CEO, D1): reading status is not a setup step, and a
 * card with a margin around it only made the list smaller than the room the window has.
 */
export function StatusWindow({
  readEveryMs = READ_EVERY_MS,
  /**
   * A machine to draw instead of asking the native side, for the browser preview's captures only
   * (`status-preview.ts`, a development build). Nothing in the packaged app passes it.
   */
  preview = null,
}: {
  readEveryMs?: number;
  preview?: DesktopStatus | null;
}) {
  // The preview's machine is already known at first render: there is no native call to wait for, and
  // a frame drawn empty and filled a moment later is a frame a capture can catch.
  const [status, setStatus] = useState<DesktopStatus | null>(preview ?? null);
  const [readiness, setReadiness] = useState<LocalReadiness | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const stack = useRef<string | null>(null);

  const read = useCallback(async () => {
    if (preview) {
      setStatus(preview);
      return preview;
    }
    try {
      const found = await boundary().invoke<DesktopStatus>("desktop_status");
      stack.current = found.intelligenceStack;
      setStatus(found);
      return found;
    } catch {
      setSaid("Turno could not read the status. Try Refresh.");
      return null;
    }
  }, [preview]);

  const checkIntelligence = useCallback(async () => {
    const id = stack.current;
    if (!id) {
      setReadiness(null);
      return;
    }
    try {
      setReadiness((await runLocalEval("status", id).report).readiness);
    } catch {
      setReadiness(null);
    }
  }, []);

  const refresh = useCallback(async () => {
    setSaid(null);
    await read();
    await checkIntelligence();
  }, [read, checkIntelligence]);

  useEffect(() => {
    /*
     * Read only while the window shows. Closing it hides it, and showing it again reads everything
     * afresh. Two things say which: the webview (Page Visibility), which on a Mac follows a
     * minimize and a hide, and the native side (`status:shown`), which on Windows is the only one
     * that does. Whichever spoke last is taken; each change is acted on once.
     *
     * Ported from CopilotKit/OpenBot, #2663 (MIT).
     */
    let timer: ReturnType<typeof setInterval> | undefined;
    let shows: boolean | null = null;
    const show = (now: boolean) => {
      if (now === shows) return;
      shows = now;
      clearInterval(timer);
      timer = undefined;
      if (!now) return;
      void refresh();
      timer = setInterval(() => void read(), readEveryMs);
    };
    show(document.visibilityState !== "hidden");
    const pageSays = () => show(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", pageSays);
    const shellSays = boundary()
      .listen<boolean>(STATUS_SHOWN_EVENT, (event) =>
        show(event.payload !== false),
      )
      .catch(() => null);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", pageSays);
      void shellSays.then((unlisten) => unlisten?.());
    };
  }, [read, refresh, readEveryMs]);

  async function act(what: Busy, run: () => Promise<unknown>) {
    setBusy(what);
    setSaid(null);
    try {
      await run();
    } catch {
      setSaid(`${BUSY_SAID[what].replace("…", "")} did not finish. Try again.`);
    } finally {
      setBusy(null);
      await refresh();
    }
  }

  const intelligence = async (action: "start" | "stop") => {
    const id = stack.current;
    if (!id) return;
    const report = await runLocalEval(action, id).report;
    if (report.outcome !== "completed") throw new Error(report.outcome);
  };

  const openbotMemory = status
    ? totalMemory([...status.processes, ...status.containers])
    : null;
  const intelligenceMemory = status
    ? totalMemory(status.intelligenceContainers)
    : null;
  const intelligenceRunning =
    (status?.intelligenceContainers.length ?? 0) > 0 && readiness !== "stopped";

  /*
   * THE ADVICE ROW, IN PORTUGUESE, FROM THE SHARED RULE. Below the recommended engine memory the
   * window says what may happen and how to fix it; it never blocks anything. `recommendedMemoryMib`
   * is read from `localReadiness`, which reads `shared/engine-memory.json`.
   */
  const memoryAdvice =
    typeof status?.engineMemoryMib === "number" &&
    status.engineMemoryMib > 0 &&
    status.engineMemoryMib < RECOMMENDED_ENGINE_MEMORY_MIB
      ? `Docker gives Turno less memory than recommended: ${formatBytes(status.engineMemoryMib * 1024 * 1024)} of ${formatBytes(RECOMMENDED_ENGINE_MEMORY_MIB * 1024 * 1024)}. It works, but it may be slow with several Bots: raise the memory limit in Docker Desktop › Settings › Resources.`
      : null;

  return (
    <main className="status-window">
      <div className="status-body">
        <header className="status-top">
          <h1>Turno status</h1>
          <p className="lede">
            What Turno is running on this computer and how much memory it uses.
          </p>
        </header>

        {!status ? (
          <StatusLine>Reading Turno’s status…</StatusLine>
        ) : (
          <>
            <section className="status-part" aria-label="Application">
              <div className="status-head">
                <h2>Application</h2>
                <span className="status-state">
                  {status.openbotRunning ? "Running" : "Stopped"}
                  {openbotMemory !== null &&
                    status.openbotRunning &&
                    ` · ${formatBytes(openbotMemory)}`}
                </span>
              </div>
              {status.vmState && (
                <p className="status-note">{VM_STATE_SAID[status.vmState]}</p>
              )}
              {status.vmDiskFull && (
                <p className="status-note full">
                  Turno’s machine is almost out of disk space. Free space on
                  this Mac and try again.
                </p>
              )}
              {status.vmError && (
                <p className="status-note full">{status.vmError}</p>
              )}
              <PartList
                group="bots"
                parts={[...status.processes, ...status.containers]}
              />
              {status.openbotRunning && (
                <div className="row">
                  {/* Restart is Compose restarting the server and worker containers this session started. */}
                  {status.openbotHeld && (
                    <button
                      type="button"
                      className="quiet"
                      disabled={busy !== null}
                      onClick={() =>
                        act("openbot-restart", async () => {
                          await boundary().invoke("restart_openbot");
                          // The supervisor brings each process back after a short backoff.
                          await new Promise((resolve) =>
                            setTimeout(resolve, 3000),
                          );
                        })
                      }
                    >
                      Restart
                    </button>
                  )}
                  <button
                    type="button"
                    className="quiet"
                    disabled={busy !== null}
                    onClick={() =>
                      act("openbot-stop", () =>
                        boundary().invoke("stop_openbot_from_status"),
                      )
                    }
                  >
                    Stop
                  </button>
                </div>
              )}
            </section>

            {status.intelligenceStack && (
              <section className="status-part" aria-label="Back end">
                <div className="status-head">
                  <h2>Back end</h2>
                  <span className="status-state">
                    {intelligenceRunning
                      ? READINESS_SAID[readiness ?? "unknown"]
                      : "Stopped"}
                    {intelligenceRunning &&
                      intelligenceMemory !== null &&
                      ` · ${formatBytes(intelligenceMemory)}`}
                  </span>
                </div>
                <PartList
                  group="back-end"
                  parts={status.intelligenceContainers}
                />
                <div className="row">
                  {intelligenceRunning ? (
                    <>
                      <button
                        type="button"
                        className="quiet"
                        disabled={busy !== null}
                        onClick={() =>
                          act("intelligence-restart", async () => {
                            await intelligence("stop");
                            await intelligence("start");
                          })
                        }
                      >
                        Restart
                      </button>
                      <button
                        type="button"
                        className="quiet"
                        disabled={busy !== null}
                        onClick={() =>
                          act("intelligence-stop", () => intelligence("stop"))
                        }
                      >
                        Stop
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="quiet"
                      disabled={busy !== null}
                      onClick={() =>
                        act("intelligence-start", () => intelligence("start"))
                      }
                    >
                      Iniciar
                    </button>
                  )}
                </div>
                {status.openbotRunning && (
                  <p className="footnote">
                    Turno uses the back end while it runs. Stopping it frees
                    memory until you start it again here.
                  </p>
                )}
              </section>
            )}

            <section className="status-part" aria-label="Container engine">
              <div className="status-head">
                <h2>
                  {status.engine
                    ? ENGINE_SAID[status.engine]
                    : ENGINE_SAID.docker}
                </h2>
                <span className="status-state">
                  {status.engine ? "Running" : "Not running"}
                </span>
              </div>
              {memoryAdvice && (
                /*
                 * ADVICE, NEVER A REFUSAL (Atlas, 16/11). An engine below the recommendation works
                 * and may be slow; the figure comes from `shared/engine-memory.json` through
                 * `localReadiness`, so this sentence and the readiness gate cannot disagree.
                 */
                <p className="footnote" data-status-memory-advice="">
                  {memoryAdvice}
                </p>
              )}
            </section>

            {busy && <StatusLine>{BUSY_SAID[busy]}</StatusLine>}
            {said && <p className="footnote">{said}</p>}

            <dl className="status-details">
              <dt>Installed at</dt>
              <dd>
                <PathText path={status.root} />
              </dd>
              <dt>Version</dt>
              <dd>
                {status.version} · {status.build}
              </dd>
              {/* Where the back end is, in words. Its stack id is for support, in Copy diagnostics. */}
              {status.intelligenceStack && (
                <>
                  <dt>Back end</dt>
                  <dd>On this computer</dd>
                </>
              )}
              {status.logFolder && (
                <>
                  <dt>Logs</dt>
                  <dd>
                    <PathText path={status.logFolder} />
                  </dd>
                </>
              )}
            </dl>

            <div className="row">
              <button
                type="button"
                className="quiet"
                disabled={busy !== null}
                onClick={() => void refresh()}
              >
                Refresh
              </button>
              <button
                type="button"
                className="quiet"
                onClick={async () => {
                  await navigator.clipboard.writeText(
                    diagnostics(status, readiness),
                  );
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}
              >
                {copied ? "Copied" : "Copy diagnostics"}
              </button>
              {/* The log stays on this computer; this is how a person finds it to share it. */}
              {status.logFolder && (
                <button
                  type="button"
                  className="quiet"
                  onClick={async () => {
                    setSaid(null);
                    try {
                      await boundary().invoke("open_log_folder");
                    } catch {
                      setSaid(
                        "Could not open the logs folder. It is under Logs, below.",
                      );
                    }
                  }}
                >
                  Open log folder
                </button>
              )}
            </div>
            <TroubleshootingLogs text={TROUBLESHOOTING} />
          </>
        )}
      </div>
    </main>
  );
}

/**
 * A path, broken only where a path may break.
 *
 * `overflow-wrap: anywhere` split "/Library/Application Support" inside "Application" in a narrow
 * window (Atlas, 16/11). A `<wbr>` after each slash gives the browser every legal break and no
 * illegal one, so the folder name stays whole and the path still fits.
 */
export function PathText({ path }: { path: string }) {
  const pieces = path.split("/");
  return (
    <>
      {pieces.map((piece, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a path's segments are positional.
        <span key={index}>
          {piece}
          {index < pieces.length - 1 ? (
            <>
              /<wbr />
            </>
          ) : null}
        </span>
      ))}
    </>
  );
}

/** Each container or process and its memory, small, under its part's heading, by what it is for. */
function PartList({ parts, group }: { parts: Part[]; group: PartGroup }) {
  if (parts.length === 0) return null;
  return (
    <ul className="status-list">
      {parts.map((part) => (
        <li key={part.name}>
          <span>{partSaidAmong(part.name, group, parts)}</span>
          <span>
            {part.memoryBytes === null ? "—" : formatBytes(part.memoryBytes)}
          </span>
        </li>
      ))}
    </ul>
  );
}
