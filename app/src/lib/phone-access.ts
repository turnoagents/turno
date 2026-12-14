/**
 * Who may reach this computer from a phone, and whether they may right now.
 *
 * Two different sources, and the screen must not confuse them:
 *
 * - **the switch** is the desktop supervisor's (`connector_status`): whether this computer is
 *   reachable at all. Without the command — an older build, or a browser — the answer is
 *   `unavailable`, which is not the same as "off", and the screen says so instead of pretending.
 * - **the devices** come from the server's own list, the same one the phone's connection is checked
 *   against. A route that does not exist yet answers 404, and the list is empty: an empty list is a
 *   true answer here ("nobody is connected"), never a made-up one.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ClientError, client } from "@/lib/client";
import { invokeDesktop } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";

/** How a phone is reaching the computer, as the computer sees it. */
export type PhoneRoute = "direct" | "relay" | "paused";

export type PhoneDevice = {
  id: string;
  /** What the person calls the phone: `iPhone de Ana`. */
  name: string;
  /** `iOS 18`, `Android 15`; empty when the phone did not say, and the screen reads "Unknown". */
  system: string;
  /** ISO-8601. */
  lastSeenAt: string;
  route: PhoneRoute;
  /** Whether the device may enter at all: `paused` is a phone that was paused, not a route. */
  state: "approved" | "paused";
};

/** A phone that asked and nobody has answered yet. */
export type PhoneRequest = {
  id: string;
  name: string;
  system: string;
  /** `Perto de São Paulo, SP (aproximado)`, from the central by IP; absent when unknown. */
  city?: string;
  /** True when this is a known phone whose key changed: the screen can say "new key". */
  keyChanged?: boolean;
  /** ISO-8601, ten minutes after the ask. */
  expiresAt: string;
};

export type PhoneList = {
  pending: PhoneRequest | null;
  devices: PhoneDevice[];
};

export type SupervisorState =
  | "off"
  | "pairing"
  | "connecting"
  | "direct"
  | "relay"
  | "paused"
  | "error"
  | "unavailable";

const LIST_PATH = "/api/computers/phones";

export function phonesQueryOptions() {
  return {
    queryKey: ["phones", "access"] as const,
    queryFn: async (): Promise<PhoneList> => {
      try {
        // The route answers `{pending, devices}` at the top level, not inside an envelope key:
        // asking `client` for `body["phones"]` returned `undefined` and the screen drew an empty
        // list (and, on a refusal, threw for the wrong reason).
        const response = await client(LIST_PATH);
        return (await response.json()) as PhoneList;
      } catch (error) {
        // A build without the route has no phones to show: that is an answer. A refused session or
        // a broken server is not — it must reach the screen, which is why this no longer swallows
        // everything that looks like a failure.
        if (error instanceof ClientError && error.status === 404)
          return { pending: null, devices: [] };
        throw error;
      }
    },
    // A request expires by itself, and the list is what the person came to look at.
    staleTime: 5_000,
    refetchInterval: 15_000,
  };
}

/** The supervisor's own state, or `unavailable` where there is no supervisor to ask. */
export function supervisorQueryOptions() {
  return {
    queryKey: ["phones", "supervisor"] as const,
    queryFn: async (): Promise<SupervisorState> => {
      if (!desktopShell()) return "unavailable";
      try {
        const status = await invokeDesktop<{ state?: string }>(
          "connector_status",
        );
        const known: SupervisorState[] = [
          "off",
          "pairing",
          "connecting",
          "direct",
          "relay",
          "paused",
          "error",
        ];
        return known.includes(status.state as SupervisorState)
          ? (status.state as SupervisorState)
          : "unavailable";
      } catch {
        // The command is not in this build yet. Saying "off" would be a guess about a real machine.
        return "unavailable";
      }
    },
    retry: false,
    staleTime: 5_000,
  };
}

export function usePhoneAccessMutations() {
  const client_ = useQueryClient();
  const refresh = () => client_.invalidateQueries({ queryKey: ["phones"] });

  const approve = useMutation({
    mutationFn: (id: string) =>
      client(`/api/computers/phones/${id}/approve`, { method: "POST" }),
    onSuccess: refresh,
  });
  const refuse = useMutation({
    mutationFn: (id: string) =>
      client(`/api/computers/phones/${id}/refuse`, { method: "POST" }),
    onSuccess: refresh,
  });
  const pause = useMutation({
    mutationFn: (id: string) =>
      client(`/api/computers/phones/${id}/pause`, { method: "POST" }),
    onSuccess: refresh,
  });
  const resume = useMutation({
    mutationFn: (id: string) =>
      client(`/api/computers/phones/${id}/resume`, { method: "POST" }),
    onSuccess: refresh,
  });
  const revoke = useMutation({
    mutationFn: (id: string) =>
      client(`/api/computers/phones/${id}`, { method: "DELETE" }),
    onSuccess: refresh,
  });

  return { approve, refuse, pause, resume, revoke };
}

/** Turning the supervisor on and off, and pausing it without revoking anything. */
/**
 * Whether the computer is published to the account at all (`GET /remote`).
 *
 * The supervisor's state says whether the tunnel is up; this says whether the computer is offered.
 * They are two facts, and the switch reads both: a computer that is offered but not started is off.
 */
export function remoteEnabledQueryOptions() {
  return {
    queryKey: ["phones", "remote"] as const,
    queryFn: async (): Promise<boolean> => {
      try {
        const response = await client("/api/computers/phones/remote");
        const answer = (await response.json().catch(() => ({}))) as {
          enabled?: boolean;
        };
        return answer.enabled === true;
      } catch {
        // A build without the route has nothing published; that is a false, not a failure.
        return false;
      }
    },
    staleTime: 5_000,
  };
}

/**
 * The remote switch. Since 28/11 it is one local action, with no authenticator code: the gate for
 * a new phone is the approval on the computer. Turning it on hands the switch to the supervisor,
 * which registers the computer with the central; turning it off pauses the link and removes the
 * computer from the account's list.
 */
export function useRemoteMutations() {
  const client_ = useQueryClient();
  const refresh = () => client_.invalidateQueries({ queryKey: ["phones"] });
  const enable = useMutation({
    mutationFn: async () => {
      await client("/api/computers/phones/remote", { method: "POST" });
      if (desktopShell()) await invokeDesktop("connector_start");
    },
    onSuccess: refresh,
  });
  const disable = useMutation({
    mutationFn: async () => {
      await client("/api/computers/phones/remote", { method: "DELETE" });
      if (desktopShell()) {
        await invokeDesktop("connector_pause");
        await invokeDesktop("connector_unpublish");
      }
    },
    onSuccess: refresh,
  });
  return { enable, disable };
}

/** `m:ss`, for the request that is about to expire. */
export function remaining(expiresAt: string, now = Date.now()): number {
  return Math.ceil(Math.max(0, Date.parse(expiresAt) - now) / 60_000);
}

/** Whether the Windows firewall notice applies: Windows, and the desktop app. */
export function needsFirewallNotice(): boolean {
  if (!desktopShell()) return false;
  return /Windows/i.test(navigator.userAgent);
}
