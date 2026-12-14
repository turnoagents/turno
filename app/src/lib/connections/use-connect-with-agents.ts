import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import i18n from "@/i18n";
import {
  ConnectSetupRequiredError,
  connectAccountMutationOptions,
  invalidateAppConnection,
} from "@/lib/plugins/mutations";
import {
  type CatalogueItem,
  connectionsQueryOptions,
  type PluginServer,
  personalConnections,
} from "@/lib/plugins/queries";

export type ConnectWithAgentsState = "choosing" | "waiting" | "done" | "error";

export type AgentGrantSelection = string[] | "all";

export type AppCapabilityItem = {
  name: string;
  description?: string;
  effect: "read" | "write";
  destructive?: boolean;
};

export type AppCapabilities = {
  source: "server" | "catalogue" | "none";
  reads: AppCapabilityItem[];
  writes: AppCapabilityItem[];
  readOnly: boolean;
  hasCapabilities: boolean;
  fallbackNotice: string | null;
};

export type UseConnectWithAgentsOptions = {
  serverKey: string;
  server?: Pick<PluginServer, "id" | "tools" | "accountMode" | "sharedOnly">;
  catalogue?: Pick<
    CatalogueItem,
    "key" | "readOnly" | "readTools" | "writeTools"
  >;
  returnTo?: "admin" | "settings";
  pollIntervalMs?: number;
  windowClosePollMs?: number;
  openWindow?: (url: string) => unknown;
  onWindowClosed?: () => void;
};

function asPopupWindow(value: unknown): Window | null {
  if (value && typeof value === "object" && "closed" in value) {
    return value as Window;
  }
  return null;
}

export type UseConnectWithAgentsResult = {
  state: ConnectWithAgentsState;
  authorizationUrl: string | null;
  error: string | null;
  selection: AgentGrantSelection | null;
  isPending: boolean;
  canChooseAgents: boolean;
  capabilities: AppCapabilities;
  start: (selection: AgentGrantSelection) => Promise<void>;
  cancel: () => void;
  reopen: () => void;
};

function defaultOpenWindow(url: string): Window | null {
  return window.open(url, "_blank");
}

function normalizeSelection(
  selection: AgentGrantSelection,
): AgentGrantSelection {
  if (selection === "all") return "all";
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of selection) {
    const trimmed = id.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Capabilities an app can expose before sign-in: discovered server tools when the app is already
 * installed with tools, static catalogue read/write lists before login, or an honest generic notice
 * when neither list is available.
 */
export function capabilitiesForApp(args: {
  server?: Pick<PluginServer, "tools">;
  catalogue?: Pick<CatalogueItem, "readOnly" | "readTools" | "writeTools">;
}): AppCapabilities {
  const serverTools = args.server?.tools ?? [];
  if (serverTools.length > 0) {
    const reads: AppCapabilityItem[] = [];
    const writes: AppCapabilityItem[] = [];
    for (const tool of serverTools) {
      const item: AppCapabilityItem = {
        name: tool.name,
        description: tool.description,
        effect: tool.effect,
        destructive: tool.destructive,
      };
      if (tool.effect === "read" && !tool.destructive) reads.push(item);
      else writes.push(item);
    }
    return {
      source: "server",
      reads,
      writes,
      readOnly: writes.length === 0,
      hasCapabilities: true,
      fallbackNotice: null,
    };
  }

  const readTools = args.catalogue?.readTools ?? [];
  const writeTools = args.catalogue?.writeTools ?? [];
  if (readTools.length > 0 || writeTools.length > 0) {
    return {
      source: "catalogue",
      reads: readTools.map((name) => ({ name, effect: "read" as const })),
      writes: writeTools.map((name) => ({ name, effect: "write" as const })),
      readOnly: Boolean(args.catalogue?.readOnly) || writeTools.length === 0,
      hasCapabilities: true,
      fallbackNotice: null,
    };
  }

  return {
    source: "none",
    reads: [],
    writes: [],
    readOnly: Boolean(args.catalogue?.readOnly),
    hasCapabilities: false,
    fallbackNotice: i18n.t(
      "You will confirm the permissions on the app's sign-in screen. Agents receive read access by default.",
    ),
  };
}

/**
 * Pre-login connect flow that carries the chosen agents through the OAuth round-trip.
 *
 * The server seals the agent selection inside the OAuth state and grants read-only tools only after
 * the connection is actually recorded. Shared apps are excluded here because their account belongs
 * to the deployment, not the person signing in.
 */
export function useConnectWithAgents(
  options: UseConnectWithAgentsOptions,
): UseConnectWithAgentsResult {
  const {
    serverKey,
    server,
    catalogue,
    returnTo = "settings",
    pollIntervalMs = 2_000,
    windowClosePollMs = 400,
    openWindow = defaultOpenWindow,
    onWindowClosed,
  } = options;
  const queryClient = useQueryClient();
  const connect = useMutation(connectAccountMutationOptions(returnTo));
  const [state, setState] = useState<ConnectWithAgentsState>("choosing");
  const [authorizationUrl, setAuthorizationUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState<AgentGrantSelection | null>(null);
  const attemptRef = useRef(0);
  const popupRef = useRef<Window | null>(null);
  const onWindowClosedRef = useRef(onWindowClosed);
  onWindowClosedRef.current = onWindowClosed;

  const canChooseAgents =
    server?.accountMode !== "shared" && server?.sharedOnly !== true;

  const capabilities = useMemo(
    () => capabilitiesForApp({ server, catalogue }),
    [server, catalogue],
  );

  useEffect(() => {
    if (state !== "waiting") return;
    let active = true;
    let checkingClose = false;
    const attempt = attemptRef.current;

    const checkConnection = async (): Promise<boolean> => {
      try {
        const result = await queryClient.fetchQuery({
          ...connectionsQueryOptions(),
          staleTime: 0,
        });
        if (!active || attemptRef.current !== attempt) return false;
        const connected = personalConnections(result.connections).some(
          (row) => row.serverId === serverKey && !row.revoked,
        );
        if (connected) {
          active = false;
          popupRef.current = null;
          void invalidateAppConnection(queryClient);
          setError(null);
          setState("done");
          return true;
        }
      } catch {
        // Transient polling failures while the user signs in do not cancel the waiting state.
      }
      return false;
    };

    const handlePopupClosed = async () => {
      if (checkingClose || !active) return;
      checkingClose = true;
      const connected = await checkConnection();
      checkingClose = false;
      if (!active || attemptRef.current !== attempt || connected) return;
      active = false;
      popupRef.current = null;
      setAuthorizationUrl(null);
      setError(null);
      setState("choosing");
      onWindowClosedRef.current?.();
    };

    const pollTimer = window.setInterval(() => {
      void checkConnection();
    }, pollIntervalMs);

    const closeTimer = window.setInterval(() => {
      const popup = popupRef.current;
      if (popup?.closed) {
        void handlePopupClosed();
      }
    }, windowClosePollMs);

    const onFocusOrVisible = () => {
      if (document.visibilityState === "hidden") return;
      const popup = popupRef.current;
      if (popup?.closed) {
        void handlePopupClosed();
      } else {
        void checkConnection();
      }
    };

    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);

    return () => {
      active = false;
      window.clearInterval(pollTimer);
      window.clearInterval(closeTimer);
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [pollIntervalMs, queryClient, serverKey, state, windowClosePollMs]);

  const start = useCallback(
    async (nextSelection: AgentGrantSelection) => {
      const attempt = ++attemptRef.current;
      if (!canChooseAgents) {
        setAuthorizationUrl(null);
        setError(i18n.t("Shared apps can't grant agents during sign-in."));
        setState("error");
        return;
      }

      const normalized = normalizeSelection(nextSelection);
      setSelection(normalized);
      setError(null);

      try {
        const result = await connect.mutateAsync({
          serverId: serverKey,
          agentIds: normalized,
        });
        if (attemptRef.current !== attempt) return;

        if (result && "connected" in result && result.connected) {
          await invalidateAppConnection(queryClient);
          if (attemptRef.current !== attempt) return;
          popupRef.current = null;
          setAuthorizationUrl(null);
          setState("done");
          return;
        }

        if (result && "authorizationUrl" in result && result.authorizationUrl) {
          setAuthorizationUrl(result.authorizationUrl);
          setState("waiting");
          popupRef.current = asPopupWindow(openWindow(result.authorizationUrl));
          return;
        }

        setAuthorizationUrl(null);
        setError(
          i18n.t(
            "Couldn't start connecting, so nothing was connected. Try again, or ask an admin if it keeps happening.",
          ),
        );
        setState("error");
      } catch (thrown) {
        if (attemptRef.current !== attempt) return;
        popupRef.current = null;
        setAuthorizationUrl(null);
        setError(
          thrown instanceof ConnectSetupRequiredError
            ? i18n.t(
                "This app isn't set up yet. Finish its setup before connecting.",
              )
            : thrown instanceof Error
              ? thrown.message
              : i18n.t(
                  "Couldn't start connecting, so nothing was connected. Try again, or ask an admin if it keeps happening.",
                ),
        );
        setState("error");
      }
    },
    [canChooseAgents, connect, openWindow, queryClient, serverKey],
  );

  const cancel = useCallback(() => {
    attemptRef.current += 1;
    popupRef.current = null;
    setAuthorizationUrl(null);
    setError(null);
    setState("choosing");
  }, []);

  const reopen = useCallback(() => {
    if (!authorizationUrl) return;
    popupRef.current = asPopupWindow(openWindow(authorizationUrl));
  }, [authorizationUrl, openWindow]);

  return {
    state,
    authorizationUrl,
    error,
    selection,
    isPending: connect.isPending,
    canChooseAgents,
    capabilities,
    start,
    cancel,
    reopen,
  };
}
