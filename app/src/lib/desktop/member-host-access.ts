import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import i18n from "@/i18n";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { appConfig } from "@/lib/generated/application-config";
import { desktopConnectionQueryOptions, invokeDesktop } from "./queries";
import { desktopShell } from "./shell";

/** The member desktop session endpoint; the webview's own cookie is the only credential. */
export const MEMBER_SESSION_PATH = "/api/host-access/desktop/session";

/** Renew this long before the server's one-hour token expires. */
export const MEMBER_RENEW_BEFORE_MS = 5 * 60_000;
/** A server clock that looks expired still gets one short retry rather than a tight loop. */
export const MEMBER_MIN_RENEW_MS = 60_000;

export type MemberHostSession = {
  token: string;
  actorId: string;
  desktopId: string;
  expiresAt: number;
};

/**
 * The active server's origin, never the fixed loopback the personal worker used.
 *
 * The window is loaded from the server it shows, so `window.location.origin` is that server. A
 * browser or a page that is not a plain origin is refused here rather than sent to the worker.
 */
export function memberBaseUrl(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== "/" && url.pathname !== "") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** When the webview asks for the next token: just before the server's expiry, never in a loop. */
export function memberRenewalDelay(
  expiresAt: number,
  now: number = Date.now(),
): number {
  return Math.max(
    MEMBER_MIN_RENEW_MS,
    expiresAt - now - MEMBER_RENEW_BEFORE_MS,
  );
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

/** A stable desktop id per active server, kept out of the token and out of the vault. */
export function memberDesktopId(
  baseUrl: string,
  storage: StorageLike = window.localStorage,
): string {
  const key = `openbot.host-access.desktop.${baseUrl}`;
  const existing = storage.getItem(key);
  if (existing) return existing;
  const id = crypto.randomUUID();
  storage.setItem(key, id);
  return id;
}

/**
 * Runs the company member's folder worker (#551).
 *
 * The webview has the member session and the active server; it mints a one-hour worker token,
 * hands it to the desktop, and repeats before it expires. The token itself lives only in the
 * desktop's credential vault and in the worker's memory; it is never written to storage or a log.
 * In the personal edition this does nothing: that worker keeps the installation token.
 */
export function useMemberHostAccess(): { error: string | null } {
  const connection = useQuery(desktopConnectionQueryOptions());
  const user = useQuery(currentUserQueryOptions());
  const [error, setError] = useState<string | null>(null);
  const name = user.data?.name ?? user.data?.email ?? null;
  const mode = connection.data?.mode;
  const address = connection.data?.address ?? null;

  useEffect(() => {
    if (!desktopShell() || mode !== "connected") return;
    // The active server the menu names; the window's own origin is the same one, and is the
    // fallback for a desktop that answers the mode without an address.
    const baseUrl =
      memberBaseUrl(address ?? "") ?? memberBaseUrl(window.location.origin);
    if (!baseUrl) {
      setError(i18n.t("This window's server address is not valid."));
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expiresAt = 0;

    const start = async () => {
      try {
        const desktopId = memberDesktopId(baseUrl);
        const response = await fetch(MEMBER_SESSION_PATH, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ desktopId }),
        });
        if (!response.ok) {
          throw new Error(
            response.status === 503
              ? i18n.t(
                  "This company's folder access is not available. Ask an administrator.",
                )
              : i18n.t(
                  "Your member session has expired. Sign in again to use folders on this computer.",
                ),
          );
        }
        const session = (await response.json()) as MemberHostSession;
        if (cancelled) return;
        if (!session.token || !Number.isFinite(session.expiresAt)) {
          throw new Error(
            i18n.t("The company's folder session could not be read."),
          );
        }
        await invokeDesktop("start_member_host_access", {
          baseUrl,
          token: session.token,
          desktopId: session.desktopId || desktopId,
          memberName: name ?? undefined,
          companyName: appConfig.brand.productName,
          locale: i18n.language,
        });
        if (cancelled) return;
        expiresAt = session.expiresAt;
        setError(null);
        if (timer) clearTimeout(timer);
        timer = setTimeout(
          () => void start(),
          memberRenewalDelay(session.expiresAt),
        );
      } catch (problem) {
        if (!cancelled)
          setError(
            problem instanceof Error
              ? problem.message
              : i18n.t("Folder access could not start on this computer."),
          );
      }
    };

    const onVisible = () => {
      if (
        document.visibilityState === "visible" &&
        expiresAt > 0 &&
        Date.now() > expiresAt - 2 * MEMBER_RENEW_BEFORE_MS
      ) {
        if (timer) clearTimeout(timer);
        void start();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    void start();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [mode, address, name]);

  return { error };
}
