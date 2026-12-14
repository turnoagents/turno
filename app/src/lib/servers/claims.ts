import { queryOptions } from "@tanstack/react-query";
import { ClientError, tryClient } from "@/lib/client";

/**
 * A one-use code that lets a server join the account (#392, #103).
 *
 * `claim` is the code's text, and it comes back once, in the answer that makes it: the server keeps
 * only its hash. `command` is the line the person pastes on the other computer; `commandForAgent`
 * is the same thing as an instruction for an AI agent. Both expire in fifteen minutes.
 */
export type ServerClaim = {
  claim: string;
  expiresAt: string;
  expiresInSeconds: number;
  command: string;
  commandForAgent: string;
};

export type ClaimInstallStep = "received" | "installing" | "linking";

/** What the screen asks while it waits: the claim's own state. */
export type ClaimState =
  | { state: "waiting"; expiresAt: string; secondsLeft: number }
  | {
      state: "installing";
      step: ClaimInstallStep;
      expiresAt: string;
      secondsLeft: number;
    }
  | {
      state: "failed";
      code: string;
      message: string;
      expiresAt: string;
      secondsLeft: number;
    }
  | { state: "expired"; expiresAt: string; secondsLeft: number }
  | {
      state: "registered";
      expiresAt: string;
      secondsLeft: number;
      server: { id: string; name: string; address: string };
    };

export const claimKeys = {
  all: ["server-claim"] as const,
  one: (claim: string) => [...claimKeys.all, claim] as const,
};

/** The message the contract fixes for "more than five open claims". */
export const CLAIM_LIMIT = "claim_limit";

/**
 * Ask for a new claim and its command. A deployment without the account's servers answers 404,
 * which is a refusal to say plainly rather than a blank screen.
 */
export async function createServerClaim(name?: string): Promise<ServerClaim> {
  const response = await tryClient("/api/servers/claims", {
    method: "POST",
    body: name ? { name } : {},
  });
  const body = (await response
    .json()
    .catch(() => null)) as Partial<ServerClaim> | null;
  if (
    !response.ok ||
    !body ||
    typeof body.claim !== "string" ||
    typeof body.command !== "string"
  ) {
    throw new ClientError(
      response.status,
      "Couldn't create the command. Try again.",
    );
  }
  return {
    claim: body.claim,
    expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : "",
    expiresInSeconds:
      typeof body.expiresInSeconds === "number" ? body.expiresInSeconds : 900,
    command: body.command,
    commandForAgent:
      typeof body.commandForAgent === "string" ? body.commandForAgent : "",
  };
}

/** Whether `error` is the claim limit, which the contract gives its own sentence. */
export function isClaimLimit(error: unknown): boolean {
  return error instanceof ClientError && error.status === 429;
}

/**
 * The command the "New server" window shows. Made once, when the window first opens, and kept for
 * as long as it works: asking again is a deliberate `refetch`, because every claim made counts
 * against the five a person can have open.
 */
export function openClaimQueryOptions() {
  return queryOptions({
    queryKey: [...claimKeys.all, "open"] as const,
    queryFn: () => createServerClaim(),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 15 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
  });
}

/**
 * The claim's state, asked every three seconds until the server registers or the command expires.
 * A failure is not the end: the same command, run again, starts over on this same claim.
 */
export function claimStateQueryOptions(claim: string | null) {
  return queryOptions({
    queryKey: claimKeys.one(claim ?? ""),
    enabled: claim !== null,
    retry: false,
    refetchInterval: (query) => {
      const current = query.state.data?.state;
      return current === "waiting" ||
        current === "installing" ||
        current === "failed"
        ? 3_000
        : false;
    },
    queryFn: async (): Promise<ClaimState> => {
      const response = await tryClient(
        `/api/servers/claims/${encodeURIComponent(claim ?? "")}`,
      );
      if (response.status === 404 || response.status === 410) {
        return { state: "expired", expiresAt: "", secondsLeft: 0 };
      }
      if (!response.ok) throw new Error("Couldn't read the command.");
      const body = (await response.json().catch(() => null)) as {
        state?: unknown;
        step?: unknown;
        code?: unknown;
        message?: unknown;
        expiresAt?: unknown;
        secondsLeft?: unknown;
        server?: unknown;
      } | null;
      const expiresAt =
        typeof body?.expiresAt === "string" ? body.expiresAt : "";
      const secondsLeft =
        typeof body?.secondsLeft === "number" ? body.secondsLeft : 0;
      if (body?.state === "registered") {
        const server = body.server as
          | { id?: unknown; name?: unknown; address?: unknown }
          | undefined;
        if (
          server &&
          typeof server.id === "string" &&
          typeof server.address === "string"
        ) {
          return {
            state: "registered",
            expiresAt,
            secondsLeft,
            server: {
              id: server.id,
              name:
                typeof server.name === "string" ? server.name : server.address,
              address: server.address,
            },
          };
        }
      }
      if (body?.state === "installing") {
        const step: ClaimInstallStep =
          body.step === "installing" || body.step === "linking"
            ? body.step
            : "received";
        return { state: "installing", step, expiresAt, secondsLeft };
      }
      if (body?.state === "failed") {
        return {
          state: "failed",
          code: typeof body.code === "string" ? body.code : "install_failed",
          message:
            typeof body.message === "string" && body.message.trim() !== ""
              ? body.message
              : "Installation failed on the server.",
          expiresAt,
          secondsLeft,
        };
      }
      if (body?.state === "expired") {
        return { state: "expired", expiresAt, secondsLeft };
      }
      return { state: "waiting", expiresAt, secondsLeft };
    },
  });
}

/** The clock's time, in the person's own zone, as the screen prints the expiry. */
export function localTime(iso: string, locale: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return at.toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

const CLAIM_FAILURE_MESSAGES: Readonly<Record<string, string>> = {
  invalid_url: "The server address in the command is invalid.",
  invalid_arg: "The install command received an invalid argument.",
  missing_claim: "The install command is missing its claim code.",
  invalid_claim: "The claim code in the install command is invalid.",
  root_required: "Run the install command as root or with sudo.",
  missing_curl:
    "The server needs curl installed before Turno can be installed.",
  missing_openssl:
    "The server needs openssl installed before Turno can be installed.",
  unsupported_os: "This server needs Ubuntu 22.04 or 24.04.",
  insufficient_cpu: "This server needs at least 2 CPU cores.",
  insufficient_ram: "This server needs at least 4 GB of RAM.",
  insufficient_disk: "This server needs at least 40 GB of free disk space.",
  port_in_use: "A required port (80 or 443) is already in use on this server.",
  download_failed: "The server couldn't download the Turno installer.",
  installer_failed: "The Turno installer stopped with an error on the server.",
  missing_env: "The installation didn't produce the server configuration file.",
  missing_public_url: "The server doesn't have a public address configured.",
  healthcheck_timeout:
    "Turno started on the server, but didn't respond in time.",
  claim_expired:
    "This install command expired. Create a new command and try again.",
  rate_limited: "Too many attempts. Wait a moment and try again.",
  claim_rejected: "Your account rejected the server link request.",
  claim_error: "The server couldn't finish linking to your account.",
  missing_token: "The account didn't return a connection token for the server.",
  missing_server_id: "The account didn't return an identifier for the server.",
  unexpected_exit: "The install script stopped unexpectedly on the server.",
  install_failed: "Couldn't install Turno on your server.",
};

/** Translate an installer failure code into the user's interface language (#109). */
export function claimFailureHeadline(
  code: string,
  t: (key: string) => string,
): string {
  const key =
    CLAIM_FAILURE_MESSAGES[code] ?? "Couldn't install Turno on your server.";
  return t(key);
}
