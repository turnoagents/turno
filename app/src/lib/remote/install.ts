/**
 * Turning the remote mode on, for the whole page, in one place.
 *
 * The app was written for a page served by the computer: `fetch` and `new WebSocket` reach the same
 * origin, and every screen is right to assume that. In remote mode the page comes from
 * `app.turnoagents.com` and the computer is behind a DataChannel, so the two primitives are swapped
 * for the shims — and nothing else in the app has to know.
 *
 * Swapping at the prototype level rather than editing the twenty `fetch` call sites and the four
 * sockets is deliberate: a call site added tomorrow works without anyone remembering this file, and
 * the one that is forgotten would be a request that silently left the computer. The shim is
 * installed once and reads the current proved `Mux` dynamically via `swapMux`, so reconnecting
 * replaces the underlying channel without stacking shims or leaving callers stuck on a dead mux.
 */
import { createMacFetch, type MacFetch } from "./http";
import type { Mux } from "./mux";
import { installRemoteWebSocket } from "./ws";

export type RemoteTransport = {
  /** The `fetch` that goes through the channel, for the callers that take one as a parameter. */
  fetch: MacFetch;
  /**
   * Replaces the active proved mux after a reconnect, or clears it (`undefined`) while a new
   * channel is still authenticating. Open sockets on the old mux close cleanly so callers
   * reconnect over the new one.
   */
  swapMux: (next: Mux | undefined) => void;
  /** Puts the page's own `fetch` and `WebSocket` back. */
  uninstall: () => void;
};

let installed: RemoteTransport | undefined;

/** Whether the page is talking to a computer over a channel right now. */
export function remoteTransport(): RemoteTransport | undefined {
  return installed;
}

/**
 * Installs the shims, once the channel is proved.
 *
 * Called after `auth-ok` and never before: a `fetch` routed to a channel that has not authenticated
 * would send the request to a peer that is not trusted yet. Calling it again while already
 * installed swaps the underlying mux without stacking two layers of patching.
 */
export function installRemoteTransport(mux: Mux): RemoteTransport {
  if (installed) {
    installed.swapMux(mux);
    return installed;
  }
  let currentMux: Mux | undefined = mux;
  const originalFetch = globalThis.fetch;
  const macFetch = createMacFetch({
    mux: () => currentMux,
    credential: () => undefined,
    origin: globalThis.location?.origin ?? "",
  });
  const wsHandle = installRemoteWebSocket(() => currentMux);

  globalThis.fetch = macFetch as typeof fetch;
  installed = {
    fetch: macFetch,
    swapMux: (next: Mux | undefined) => {
      if (next === currentMux) return;
      currentMux = next;
      wsHandle.closeOpen(
        1006,
        next ? "channel replaced" : "channel closed",
        next,
      );
    },
    uninstall: () => {
      currentMux = undefined;
      globalThis.fetch = originalFetch;
      wsHandle.restore();
      installed = undefined;
    },
  };
  return installed;
}

/**
 * The `fetch` a module should use.
 *
 * A module that takes `fetch` as a value (or a test that passes a double) reads this instead of the
 * global, so it is explicit about the fact that it may be routed.
 */
export function transportFetch(): typeof fetch {
  return (installed?.fetch ?? globalThis.fetch) as typeof fetch;
}
