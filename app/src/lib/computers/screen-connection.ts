/** Small transport lifecycle shared by the live viewer and deterministic reconnect tests. */

/** How every frame the computer sends starts: `JSON.stringify({ type: "frame", ... })`. */
export const FRAME_PREFIX = '{"type":"frame"';

/** What the screen sends back as each frame reaches it, when the computer has asked for it. */
export const FRAME_RECEIVED = '{"type":"frame-received"}';

export type ScreenSocket = {
  onopen: (() => void | Promise<void>) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  close: () => void;
};
type Options = {
  open: () => ScreenSocket;
  verifyOwnership: () => Promise<boolean>;
  onReady: (ready: boolean) => void;
  onProblem: (problem: string | null) => void;
  /**
   * Whether a dropped stream is being retried on its own.
   *
   * Separate from `onProblem` on purpose. A retry in progress is routine (a deploy, a laptop waking,
   * a load balancer recycling a connection) and is drawn as a small badge over the screen. A problem
   * is what is left once the retries are spent, and only that gets the overlay with a Retry button.
   * Both used to arrive through `onProblem`, so every brief blip covered the screen with the same
   * panel a dead connection gets.
   */
  onReconnecting?: (reconnecting: boolean) => void;
  onDisconnect: () => void;
  onMessage: (event: { data: unknown }) => void;
  schedule?: (run: () => void, delay: number) => () => void;
  /** How long one attempt may take to open before it is given up. See `CONNECT_TIMEOUT_MS`. */
  connectTimeoutMs?: number;
  /** The clock each attempt's deadline runs on, apart from the retries' `schedule`. A test hands its own. */
  deadline?: (run: () => void, delay: number) => () => void;
  /** What is said once the retries are spent. The live screen's sentence unless told otherwise. */
  disconnected?: string;
};
const BACKOFF = [500, 1000, 2000, 4000, 8000];
/**
 * How long one attempt to connect may take to open.
 *
 * A browser gives a socket that never opens (a computer that keeps crashing, a connection held half
 * open by something in between) no deadline of its own: it waited for minutes, "Reconnecting…" for
 * ever, and the backoff never ran. Each attempt is now given up after this and counts as a drop, as
 * reconnecting-websocket's `connectionTimeout` does (4 s there). Longer here: the socket goes
 * through the server to the computer, and a computer just woken answers slower than a page.
 */
export const CONNECT_TIMEOUT_MS = 10_000;
export function connectScreen(options: Options) {
  let stopped = false;
  let attempts = 0;
  let socket: ScreenSocket | undefined;
  let cancelTimer: (() => void) | undefined;
  /** The deadline of the attempt under way, until it opens or ends. */
  let cancelDeadline: (() => void) | undefined;
  const schedule =
    options.schedule ??
    ((run, delay) => {
      const timer = setTimeout(run, delay);
      return () => clearTimeout(timer);
    });
  const deadline =
    options.deadline ??
    ((run: () => void, delay: number) => {
      const timer = setTimeout(run, delay);
      return () => clearTimeout(timer);
    });
  const connect = () => {
    if (stopped) return;
    const current = options.open();
    socket = current;
    let disconnected = false;
    let opened = false;
    const owns = () => !stopped && socket === current && !disconnected;
    const disconnect = () => {
      if (!owns()) return;
      disconnected = true;
      cancelDeadline?.();
      options.onDisconnect();
      options.onReady(false);
      const delay = BACKOFF[attempts++];
      if (delay === undefined) {
        options.onReconnecting?.(false);
        options.onProblem(
          options.disconnected ??
            "The live screen is disconnected. Retry to reconnect.",
        );
        return;
      }
      options.onReconnecting?.(true);
      cancelTimer = schedule(connect, delay);
    };
    // Not opened by its deadline: given up as a drop, so the backoff runs and the next attempt is made.
    cancelDeadline?.();
    cancelDeadline = deadline(() => {
      if (opened || !owns()) return;
      disconnect();
      current.close();
    }, options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS);
    current.onopen = async () => {
      opened = true;
      cancelDeadline?.();
      // The initial mount receives freshly polled ownership from its parent. Reconnect must refresh it.
      const permitted =
        attempts === 0 || (await options.verifyOwnership().catch(() => false));
      if (!owns()) return;
      options.onReconnecting?.(false);
      options.onProblem(null);
      options.onReady(permitted);
    };
    current.onmessage = (event) => {
      if (!owns()) return;
      // A frame is most of what arrives, and the screen parses it itself. Told apart by how it starts,
      // so a frame of a hundred kilobytes is not parsed twice.
      if (
        typeof event.data === "string" &&
        event.data.startsWith(FRAME_PREFIX)
      ) {
        // A frame means this socket recovered, so the next drop starts the backoff over.
        attempts = 0;
        options.onMessage(event);
        return;
      }
      let message: { type?: string; error?: string } | undefined;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        /* Frame parser handles malformed input. */
      }
      if (message?.type === "error") {
        // The server deliberately leaves superseded sockets open. Never compete with the other tab.
        // A fatal error is one no retry will change (a computer that runs no commands has no terminal).
        if (
          (message as { fatal?: unknown }).fatal === true ||
          /superseded|another (?:viewer|screen)|opened elsewhere|watched somewhere else|another tab/i.test(
            message.error ?? "",
          )
        ) {
          stopped = true;
          cancelTimer?.();
          cancelDeadline?.();
          options.onReconnecting?.(false);
          options.onDisconnect();
          options.onReady(false);
          options.onProblem(
            message.error ??
              "This screen is open in another tab. Retry to take it here.",
          );
          current.close();
          return;
        }
      }
      // A frame means this socket recovered, so the next drop starts the backoff over. Without
      // this, drops a viewer had already recovered from used up the retries for good.
      if (message?.type === "frame" || message?.type === "ready") attempts = 0;
      options.onMessage(event);
    };
    current.onerror = () => {
      disconnect();
      current.close();
    };
    current.onclose = disconnect;
  };
  connect();
  return {
    stop: () => {
      stopped = true;
      cancelTimer?.();
      cancelDeadline?.();
      options.onReconnecting?.(false);
      options.onReady(false);
      socket?.close();
    },
  };
}
