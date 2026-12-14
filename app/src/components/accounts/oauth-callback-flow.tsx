import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Scope } from "@/lib/accounts/queries";
import { desktopShell } from "@/lib/desktop/shell";
import {
  Actions,
  ExternalLink,
  PendingDot,
  TextLink,
} from "../first-run/parts";

export type OAuthRelayTarget = "gemini" | "claude" | "chatgpt";

export type OAuthRelayStatus = "idle" | "starting" | "ready" | "unavailable";

/** Extract the OAuth `state` query parameter from a sign-in URL, if present. */
export function extractStateFromUrl(
  rawUrl: string | null | undefined,
): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    const state = parsed.searchParams.get("state");
    return state && state.length > 0 ? state : null;
  } catch {
    return null;
  }
}

/**
 * Whether a pasted string looks like an OAuth authorization code (e.g. Claude `code#state`)
 * so pasting it can auto-submit without firing mid-typing on short or spaced text.
 */
export function looksLikeOAuthCode(raw: string): boolean {
  const value = raw.trim();
  return value.length >= 12 && !/\s/.test(value);
}

/**
 * Whether a pasted string looks like an OAuth redirect URL (e.g. `http://localhost:.../callback?code=...`)
 * so pasting it can finish the sign-in automatically.
 */
export function looksLikeOAuthCallbackUrl(raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    return parsed.searchParams.has("code") || parsed.searchParams.has("error");
  } catch {
    return false;
  }
}

/** Reads trimmed plain text from the clipboard when permitted, or `null` when unavailable. */
export async function readClipboardText(): Promise<string | null> {
  try {
    if (typeof navigator === "undefined" || !navigator.clipboard?.readText) {
      return null;
    }
    const text = (await navigator.clipboard.readText()).trim();
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

/**
 * Manage the Mac Desktop ephemeral loopback OAuth callback relay for a single login (#809).
 *
 * Independent of the surrounding screen so both Connections and Onboarding can reuse it.
 * - Opens the relay strictly when `active`, `loginId`, `port`, and `desktopShell()` are present.
 * - Reports `status === "ready"` only after the Mac shell confirms the loopback port is bound.
 * - Reports `status === "unavailable"` and invokes `onUnavailable` when the shell refuses or
 *   cannot bind the port (e.g. port 1455 busy).
 * - Always closes the relay on deactivation, unmount, or explicit `stop()`.
 */
export function useOAuthCallbackRelay(params: {
  target: OAuthRelayTarget;
  active: boolean;
  loginId: string | null;
  port: number | null | undefined;
  accountId?: string | null;
  scope?: Scope;
  expectedState?: string | null;
  onUnavailable?: () => void;
}): {
  status: OAuthRelayStatus;
  stop: () => Promise<void>;
} {
  const { i18n } = useTranslation();
  const { target, active, loginId, port, accountId, scope, expectedState } =
    params;
  const [status, setStatus] = useState<OAuthRelayStatus>("idle");
  const onUnavailableRef = useRef(params.onUnavailable);
  onUnavailableRef.current = params.onUnavailable;
  const activeLoginRef = useRef<string | null>(null);

  const stop = useCallback(async () => {
    const shell = desktopShell();
    const id = activeLoginRef.current ?? loginId;
    activeLoginRef.current = null;
    if (shell && id) {
      await shell
        .invoke("stop_oauth_callback_relay", { loginId: id })
        .catch(() => undefined);
    }
  }, [loginId]);

  useEffect(() => {
    const shell = desktopShell();
    if (!active || !loginId || !port) {
      if (activeLoginRef.current && shell) {
        const previousId = activeLoginRef.current;
        activeLoginRef.current = null;
        void shell
          .invoke("stop_oauth_callback_relay", { loginId: previousId })
          .catch(() => undefined);
      }
      setStatus("idle");
      return;
    }
    if (!shell) {
      setStatus("unavailable");
      return;
    }

    let cancelled = false;
    activeLoginRef.current = loginId;
    setStatus("starting");

    void shell
      .invoke("start_oauth_callback_relay", {
        target,
        port,
        loginId,
        accountId: accountId ?? null,
        scope: scope ?? null,
        expectedState: expectedState ?? null,
        language: i18n.language,
      })
      .then(() => {
        if (cancelled) return;
        setStatus("ready");
      })
      .catch(() => {
        if (cancelled) return;
        activeLoginRef.current = null;
        setStatus("unavailable");
        onUnavailableRef.current?.();
      });

    return () => {
      cancelled = true;
      activeLoginRef.current = null;
      void shell
        .invoke("stop_oauth_callback_relay", { loginId })
        .catch(() => undefined);
    };
  }, [
    target,
    active,
    loginId,
    port,
    accountId,
    scope,
    expectedState,
    i18n.language,
  ]);

  return { status, stop };
}

/**
 * Reusable waiting state for browser-callback OAuth sign-in (#809).
 *
 * Independent of the surrounding screen (usable in Connections and Onboarding).
 * Never auto-opens a browser window: the official page opens only when the person clicks the button,
 * and only after the Mac callback relay confirms the loopback port is bound.
 */
export function OAuthCallbackWaiting({
  description,
  actionLabel,
  url,
  openingLabel,
  relayReady,
  error,
  disabled = false,
  onUseCode,
  onCancel,
}: {
  description: string;
  actionLabel: string;
  url: string | null;
  openingLabel: string;
  relayReady: boolean;
  error?: string | null;
  disabled?: boolean;
  onUseCode: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <p className="mb-4 max-w-[46ch] text-base text-muted-foreground">
        {description}
      </p>
      <Actions>
        {relayReady && url ? (
          <ExternalLink href={url}>{actionLabel} ↗</ExternalLink>
        ) : (
          <span className="text-base text-muted-foreground" role="status">
            {openingLabel}
          </span>
        )}
      </Actions>
      <p
        className="mt-5 mb-4 flex items-center gap-3 text-base text-muted-foreground"
        role="status"
      >
        <PendingDot />
        {t("Waiting for you to authorize in the browser…")}
      </p>
      {error ? (
        <p className="mb-4 text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <p className="mb-4 text-sm">
        <TextLink
          className="disabled:pointer-events-none disabled:opacity-50"
          disabled={disabled}
          onClick={onUseCode}
        >
          {t("Didn't return automatically? Use a code")}
        </TextLink>
      </p>
      <Actions>
        <TextLink
          className="disabled:pointer-events-none disabled:opacity-50"
          disabled={disabled}
          onClick={onCancel}
        >
          {t("Cancel")}
        </TextLink>
      </Actions>
    </>
  );
}
