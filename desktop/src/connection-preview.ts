/**
 * The connection commands, answered in the browser for the screens' preview and captures.
 *
 * Only in a development build and only when the address says `?preview=connection&state=…`. The
 * real app is always reached through `connectionInvoke` in `connection.ts`; nothing here runs in a
 * packaged build or when the desktop shell is present.
 */
import type { Problem } from "./Problem";

export type ConnectionPreviewState =
  | "welcome"
  | "checking"
  | "waiting"
  | "error"
  | "failed"
  | "opening";

const STATES: readonly ConnectionPreviewState[] = [
  "welcome",
  "checking",
  "waiting",
  "error",
  "failed",
  "opening",
];

export function connectionPreviewState(): ConnectionPreviewState | null {
  if (typeof window === "undefined") return null;
  // Bun's test runtime and a packaged build do not have Vite's `import.meta.env`; only a Vite
  // development build carries the preview.
  const env = (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env;
  if (env?.DEV !== true) return null;
  const params = new URLSearchParams(window.location.search);
  if (params.get("preview") !== "connection") return null;
  const state = params.get("state") as ConnectionPreviewState | null;
  return state && STATES.includes(state) ? state : "welcome";
}

const pending = <T>() => new Promise<T>(() => {});

const problem: Problem = {
  said: "That address isn't a Turno we can connect to. Check it and try again.",
  kind: "address-invalid",
};

/** A sign-in that did not start: the screen's own notice, with the buttons still there to try again. */
const signInProblem: Problem = {
  said: "Could not open the Google sign-in. Try again or sign in with email.",
  kind: "sign-in-failed",
};

/** The preview's answer to one command, or null when the call is not the preview's. */
export function connectionPreviewInvoke<T>(
  command: string,
  args?: unknown,
): Promise<T> | null {
  const state = connectionPreviewState();
  if (!state) return null;
  switch (command) {
    case "connection":
      return Promise.resolve({
        mode: "connected",
        address: "https://app.turnoagents.com",
        organizationId: null,
        signedIn: state === "opening",
      } as T);
    case "take_connection_notice":
      return Promise.resolve(null) as Promise<T>;
    case "check_openbot_address":
      if (state === "checking") return pending<T>();
      if (state === "error") return Promise.reject(problem) as Promise<T>;
      return Promise.resolve({
        address:
          (args as { address?: string } | undefined)?.address ??
          "https://app.turnoagents.com",
      } as T);
    case "connect_to_openbot":
      if (state === "waiting") return pending<T>();
      if (state === "error") return Promise.reject(problem) as Promise<T>;
      if (state === "failed")
        return Promise.reject(signInProblem) as Promise<T>;
      return Promise.resolve(null) as Promise<T>;
    case "cancel_connect":
      return Promise.resolve(null) as Promise<T>;
    case "show_connected":
      return Promise.resolve(null) as Promise<T>;
    case "use_this_computer":
      return Promise.resolve(null) as Promise<T>;
    case "sign_out_of_openbot":
      return Promise.resolve(null) as Promise<T>;
    default:
      return null;
  }
}
