/**
 * The bridge's client for the server's durable run journal.
 *
 * A record is best-effort for the stream and authoritative for reconciliation: if the server cannot
 * be reached, the run still streams and the person still sees it, but the bridge cannot promise it
 * will be stopped after a restart. Failures are logged by the caller, never turned into a failed run.
 */
export type HermesRunStatus =
  | "queued"
  | "running"
  | "waiting"
  | "completed"
  | "cancelled"
  | "lost";

export type HermesRunRecord = {
  openbotRunId: string;
  threadId: string;
  botId: string;
  actorId: string;
  hermesRunId: string | null;
  sessionId: string | null;
  sessionGeneration: number;
  lastSeq: number;
  status: HermesRunStatus;
  approvalId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

export type HermesRunRegistration = {
  /** The signed assertion OpenBot put in `forwardedProps.openbotRun`. */
  run: string;
  status: HermesRunStatus;
  hermesRunId?: string;
  sessionId?: string;
  sessionGeneration?: number;
  lastSeq?: number;
  approvalId?: string;
  error?: string;
};

export type HermesRunRegistry = {
  register(input: HermesRunRegistration): Promise<void>;
  get(openbotRunId: string): Promise<HermesRunRecord | null>;
  listActive(botId: string): Promise<HermesRunRecord[]>;
  markLost(openbotRunId: string, reason: string): Promise<void>;
  /**
   * The Bot's profile lease, taken before a run and held while it lives. `busy` means another run
   * of the same Bot holds it; the server names the Bot from the run's signed assertion.
   */
  acquireLease(run: string, messageId?: string): Promise<LeaseAttempt>;
  /** `waitingForApproval` records whether the run is parked on an approval; omitted, it is kept. */
  renewLease(run: string, waitingForApproval?: boolean): Promise<boolean>;
  releaseLease(run: string): Promise<boolean>;
};

/**
 * `busy` names the reason: a run parked on an approval, in `threadId`, or an ordinary run the caller
 * may wait for.
 */
export type LeaseAttempt =
  | { state: "acquired" }
  | { state: "busy"; waitingForApproval: boolean; threadId?: string };

const TIMEOUT_MS = 10_000;

export function createHermesRunRegistry(
  baseUrl: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): HermesRunRegistry {
  const url = (path = "") => `${baseUrl.replace(/\/+$/, "")}${path}`;
  const request = async (
    path: string,
    init: RequestInit = {},
  ): Promise<Response> => {
    const response = await fetchImpl(url(path), {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...init.headers,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok)
      throw new Error(`The run journal answered ${response.status}.`);
    return response;
  };

  return {
    async register(input) {
      await request("", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },

    async get(openbotRunId) {
      const response = await fetchImpl(
        url(`/${encodeURIComponent(openbotRunId)}`),
        {
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
          },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
      );
      if (response.status === 404) return null;
      if (!response.ok)
        throw new Error(`The run journal answered ${response.status}.`);
      const body = (await response.json().catch(() => null)) as {
        run?: HermesRunRecord;
      } | null;
      return body?.run ?? null;
    },

    async listActive(botId) {
      const response = await request(`?botId=${encodeURIComponent(botId)}`);
      const body = (await response.json().catch(() => ({}))) as {
        runs?: HermesRunRecord[];
      };
      return body.runs ?? [];
    },

    async markLost(openbotRunId, reason) {
      await request(`/${encodeURIComponent(openbotRunId)}/lost`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
    },

    async acquireLease(run, messageId) {
      const response = await fetchImpl(url("/leases/acquire"), {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({ run, ...(messageId ? { messageId } : {}) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 409) {
        const body = (await response.json().catch(() => ({}))) as {
          code?: string;
          threadId?: string;
        };
        return {
          state: "busy",
          waitingForApproval: body.code === "waiting_for_approval",
          ...(body.threadId ? { threadId: body.threadId } : {}),
        };
      }
      if (!response.ok)
        throw new Error(`The run journal answered ${response.status}.`);
      return { state: "acquired" };
    },

    async renewLease(run, waitingForApproval) {
      const response = await fetchImpl(url("/leases/renew"), {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          run,
          ...(waitingForApproval === undefined ? {} : { waitingForApproval }),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 409) return false;
      if (!response.ok)
        throw new Error(`The run journal answered ${response.status}.`);
      return true;
    },

    async releaseLease(run) {
      const response = await request("/leases/release", {
        method: "POST",
        body: JSON.stringify({ run }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        released?: boolean;
      };
      return body.released === true;
    },
  };
}
