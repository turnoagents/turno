import { useQuery } from "@tanstack/react-query";
import type {
  DesktopAppUpdate,
  DesktopAppUpdateCheck,
} from "@/lib/desktop/queries";
import { desktopAppUpdateQueryOptions } from "@/lib/desktop/queries";

/**
 * Where the desktop app's own update stands, in the five words a person uses. The app web never
 * reads the feed: the desktop answers (`update_offer`, `check_update`) and this only names it.
 */
export type AppUpdateState =
  | { kind: "upToDate"; current: string }
  | { kind: "available"; current: string; version: string }
  | {
      kind: "downloading";
      current: string;
      version: string | null;
      /** 0 to 100, or null while the size is not known yet. */
      percent: number | null;
      /** Conversations still answering before the install restarts (#762), or null. */
      waiting: number | null;
    }
  /** Installed; the desktop restarts by itself in a moment. */
  | { kind: "readyToRestart"; current: string; version: string | null }
  /** An internal or candidate build, which never updates itself. */
  | { kind: "notOffered"; current: string };

export function appUpdateState(
  offer: DesktopAppUpdate,
  found?: DesktopAppUpdateCheck | null,
): AppUpdateState {
  const { current } = offer;
  const version =
    offer.version ?? (found && "version" in found ? found.version : null);
  if (offer.installing?.restarting)
    return { kind: "readyToRestart", current, version };
  if (offer.installing) {
    const { downloaded, total, waitingConversations } = offer.installing;
    return {
      kind: "downloading",
      current,
      version,
      percent: total
        ? Math.min(100, Math.round((downloaded / total) * 100))
        : null,
      waiting:
        typeof waitingConversations === "number" && waitingConversations > 0
          ? waitingConversations
          : null,
    };
  }
  if (offer.updatesItself === false || found?.found === "notOffered")
    return { kind: "notOffered", current };
  if (version) return { kind: "available", current, version };
  return { kind: "upToDate", current };
}

/**
 * Whether the desktop app has a newer version to offer, for the dot on Settings in the rail. False
 * everywhere but inside the desktop app (the query is never asked there) and while one is installing.
 */
export function useAppUpdateAvailable(): boolean {
  const offer = useQuery(desktopAppUpdateQueryOptions());
  return Boolean(offer.data?.version) && offer.data?.updatesItself !== false;
}
