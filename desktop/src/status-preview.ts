/**
 * The Status window's own browser preview, for captures (#445).
 *
 * Only in a development build, and only when the address says `?preview=status&state=…`. The real
 * window reads its machine through `invoke("desktop_status")`, which needs the native shell; this
 * module hands the same component a plausible one, so the screen drawn is the screen a person reads.
 */
import type { DesktopStatus } from "./StatusWindow";

export type StatusPreviewState = "running" | "stopped";

const STATES: readonly StatusPreviewState[] = ["running", "stopped"];

export function statusPreviewState(): StatusPreviewState | null {
  if (typeof window === "undefined") return null;
  const env = (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env;
  if (env?.DEV !== true) return null;
  const params = new URLSearchParams(window.location.search);
  if (params.get("preview") !== "status") return null;
  const state = params.get("state") as StatusPreviewState | null;
  return state && STATES.includes(state) ? state : "running";
}

/** A machine with Turno on it, and a back end beside it: the screen a person opens to read. */
export function statusPreview(status: StatusPreviewState): DesktopStatus {
  const running = status === "running";
  return {
    openbotRunning: running,
    openbotHeld: false,
    engine: "docker",
    engineMemoryMib: 6144,
    root: "/Users/someone/Turno",
    appPort: 3010,
    version: "1.1.0",
    build: "Compilado em 2026-11-22 09:00 UTC",
    buildCommit: "4cd7279",
    buildBranch: "nexus/beta11",
    logFolder: "/Users/someone/Library/Logs/Turno",
    intelligenceStack: "local-abc",
    processes: running
      ? [
          { name: "server", memoryBytes: 214_000_000 },
          { name: "worker", memoryBytes: 96_000_000 },
        ]
      : [],
    containers: running
      ? [
          { name: "openbot-desktop-server-1", memoryBytes: 402_000_000 },
          { name: "openbot-desktop-postgres-1", memoryBytes: 158_000_000 },
        ]
      : [],
    intelligenceContainers: running
      ? [{ name: "k3d-local-abc-server-0", memoryBytes: 2_450_000_000 }]
      : [],
  };
}
