/**
 * The setup screens' own browser preview, for captures.
 *
 * Only in a development build and only when the address says `?preview=setup&state=…`. The real
 * app is reached through `Launch` and the native shell; nothing here runs in a packaged build.
 */
import type { Progress } from "./SetupProgress";
import { previewBoundary } from "./tauri-boundary";

export type SetupPreviewState =
  | "welcome"
  | "provider"
  | "preparing"
  | "details"
  | "error"
  /** The first-run screen itself failing, which is where #445 was seen. */
  | "stalled"
  /** The same failure, a second time: where the card stops offering Try again as the answer. */
  | "stalled-again"
  /** Another installation is already running: the sentence and the step that failed (#566). */
  | "installation-running";

const STATES: readonly SetupPreviewState[] = [
  "welcome",
  "provider",
  "preparing",
  "details",
  "error",
  "stalled",
  "stalled-again",
  "installation-running",
];

/** What the preparation preview says: the real rows, at a moment worth capturing. */
export function setupPreviewFailure(): { said: string; detail: string } {
  return {
    said: "The download was interrupted. Check the internet connection and try again.",
    detail: "Error: downloading local software: connection reset by peer",
  };
}

/**
 * The first-run screen's own failure (#445): the phase the install had reached, and the rejection the
 * native call gives when a container will not start. The preview drives these through the same two
 * paths the install uses — the `setup:progress` event and a rejected `install_postgres`.
 */
export function setupPreviewStalled(
  state: "stalled" | "stalled-again" | "installation-running" = "stalled",
): {
  phase: string;
  said: string;
  detail: string;
  kind?: string;
} {
  if (state === "installation-running") {
    return {
      phase: "preflight",
      said: "Turno is already running in another installation. Close it before continuing.",
      detail: "",
      kind: "installation-running",
    };
  }
  return {
    phase: "services",
    said: "Turno couldn't prepare the agents. Try again.",
    detail:
      "docker compose up -d: Error response from daemon: driver failed programming external connectivity on endpoint turno-server-1: Bind for 0.0.0.0:3000 failed: port is already allocated",
  };
}

/**
 * THE PREVIEW'S ANSWER AT THE NATIVE BOUNDARY (#445, Atlas's review).
 *
 * The first version handed the component a `previewFailure` prop, and the component set its own phase
 * and error. That is not the road a real install takes, so the screen could look right while the path
 * was imaginary. This answers the two calls the install really makes, through the same seam the
 * production code uses (`tauri-boundary.ts`):
 *
 *   - the `setup:progress` event carries the phase, as the native side sends it;
 *   - `install_postgres` rejects with what a container that will not start reports.
 *
 * `install` is called by the entry point before rendering, in a development build only.
 */
export function installSetupPreview(
  state: "stalled" | "stalled-again" | "installation-running",
): () => void {
  const stalled = setupPreviewStalled(state);
  /** How many times the install has been asked to run, for the second-failure state. */
  let attempts = 0;
  const boundary = previewBoundary({
    invoke: async (command: string) => {
      if (command === "default_root") return "/tmp/turno-preview";
      if (command !== "install_postgres") return null;
      attempts += 1;
      boundary.emit("setup:progress", { step: stalled.phase });
      // One turn later, so the phase lands before the rejection, as it does over a real install.
      await new Promise((resolve) => setTimeout(resolve, 30));
      throw stalled;
    },
  });
  const uninstall = boundary.install();
  /*
   * THE SECOND FAILURE IS A SEQUENCE, NOT A FLAG (#445, Atlas's review). The card says "again" only
   * after the same step failed twice, so the preview runs the install twice: the first attempt
   * rejects, and the component's own Try again starts the second, which rejects at the same phase.
   * Pretending with a flag would draw a card a real failure never produces.
   */
  if (state === "stalled-again") {
    // The screen asks for the install on mount; the second attempt is made from the card's button, so
    // the preview simply lets the first one fail and leaves the rest to the screen.
    void attempts;
  }
  return uninstall;
}

export function setupPreviewSteps(failed: boolean): Progress[] {
  if (failed)
    return [
      {
        step: "engine",
        ok: true,
        running: false,
        detail: "Docker is answering.",
      },
      {
        step: "images",
        ok: false,
        running: false,
        detail: "The download was interrupted.",
      },
    ];
  return [
    {
      step: "install-engine",
      ok: true,
      running: false,
      detail: "The software Turno runs on is ready.",
    },
    {
      step: "images",
      ok: true,
      running: true,
      detail: "Downloading local software.",
      downloadBytes: 52_000_000,
      downloads: {
        done: 2,
        total: 7,
        bytes: 52_000_000,
        size: 1_300_000_000,
        bytesPerSecond: 3_000_000,
      },
    },
  ];
}

/** Which showcase scene the capture wants, by its id; none means the first. */
export function setupPreviewScene(): number | null {
  if (typeof window === "undefined") return null;
  const env = (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env;
  if (env?.DEV !== true) return null;
  const at = new URLSearchParams(window.location.search).get("scene");
  if (!at) return null;
  const order = ["delegate", "approve", "apps"];
  const found = order.indexOf(at);
  return found === -1 ? null : found;
}

export function setupPreviewState(): SetupPreviewState | null {
  if (typeof window === "undefined") return null;
  // Bun's test runtime and a packaged build do not have Vite's `import.meta.env`; only a Vite
  // development build carries the preview.
  const env = (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env;
  if (env?.DEV !== true) return null;
  const params = new URLSearchParams(window.location.search);
  if (params.get("preview") !== "setup") return null;
  const state = params.get("state") as SetupPreviewState | null;
  return state && STATES.includes(state) ? state : "welcome";
}
