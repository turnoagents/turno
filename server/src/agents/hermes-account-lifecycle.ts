import {
  type HermesBootRecoveryControl,
  recoverHermesOnBoot,
} from "./hermes-boot-recovery";
import {
  createHermesDisconnect,
  type HermesDisconnectControl,
} from "./hermes-disconnect";
import type { createHermesDisconnectAudit } from "./hermes-disconnect-audit";
import type { AgentHermesRun, AgentHermesRunStore } from "./hermes-runs";

export type HermesIdentity = { pid: number; generation: string };

/** The slice of `createHermesAdmission` this module needs, so tests can use the real one. */
export type HermesAdmissionPort = {
  withExclusive<T>(work: () => Promise<T>): Promise<T>;
  withAdmission<T>(work: () => Promise<T>): Promise<T>;
  closeAdmission(): Promise<string>;
  openAdmission(owner: string): Promise<void>;
  recoverDisconnecting(
    finish: (owner: string) => Promise<void>,
  ): Promise<boolean>;
  close?(): Promise<void>;
};

export type HermesGatewayPort = {
  identity(): Promise<HermesIdentity>;
  current(): Promise<{ running: boolean; identity: HermesIdentity | null }>;
  stop(old: HermesIdentity): Promise<void>;
  start(old: HermesIdentity): Promise<HermesIdentity>;
  startStopped(): Promise<HermesIdentity>;
};

export type HermesPoolPort = {
  clear(): Promise<unknown>;
  verify(): Promise<void>;
};

export type HermesAccountAuditPort = ReturnType<
  typeof createHermesDisconnectAudit
>;

/**
 * Wires the M5b disconnect sequence to real ports.
 *
 * The production caller supplies the Docker gateway, the Hermes auth remover and the persistent
 * admission. Tests supply the same interfaces with fakes. The only state held across a call is one
 * disconnect's verified identities and captured active runs; the persistent fence, not this state,
 * is what survives a process death.
 */
export function createHermesAccountLifecycle(options: {
  installation: string;
  provider: string;
  /** This company's Bots. Never the deployment's whole roster: cancellation is scoped by these. */
  botIds: readonly string[] | (() => Promise<readonly string[]>);
  admission: HermesAdmissionPort;
  runs: AgentHermesRunStore;
  gateway: HermesGatewayPort;
  pool: HermesPoolPort;
  audit: HermesAccountAuditPort;
  /** True when this owner's interrupted recovery already wrote its audit row. */
  hasRecoveryAudit?: (owner: string) => Promise<boolean>;
  /** Optional proof hook: a new run must be refused with the credential gone. */
  verifyNoCredential?: () => Promise<void>;
  /** Optional best-effort per-run stop before the verified gateway termination. */
  stopRuns?: (
    runs: readonly AgentHermesRun[],
    signal: AbortSignal,
  ) => Promise<void>;
  stopRequestTimeoutMs?: number;
}) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(options.installation))
    throw new Error("Invalid Hermes installation.");
  if (Array.isArray(options.botIds) && options.botIds.length === 0)
    throw new Error("A disconnect needs at least one Bot of this company.");

  /*
   * A fixed list is checked above; a resolver is read at each step, so the Bots of this company are
   * the ones that exist when the disconnect runs. No Bots at all cancels nothing and still disconnects.
   */
  const resolveBotIds = async (): Promise<string[]> => {
    const listed =
      typeof options.botIds === "function"
        ? await options.botIds()
        : options.botIds;
    return [...new Set(listed)];
  };
  let owner = "";
  let old: HermesIdentity | undefined;
  let actor: string | undefined;
  let active: AgentHermesRun[] = [];

  const control: HermesDisconnectControl = {
    async withExclusive<T>(work: () => Promise<T>): Promise<T> {
      return options.admission.withExclusive(work);
    },
    async closeAdmission() {
      owner = await options.admission.closeAdmission();
      old = await options.gateway.identity();
      const botIds = await resolveBotIds();
      const rows = await Promise.all(
        botIds.map((botId) => options.runs.listActive(botId)),
      );
      active = rows.flat();
      return old;
    },
    async requestStopRuns(signal) {
      if (!options.stopRuns) return;
      await options.stopRuns(
        active.filter((run) => run.hermesRunId !== null),
        signal,
      );
    },
    async cancelRunsAndApprovals() {
      await options.runs.cancelForDisconnect(await resolveBotIds());
    },
    async stopGateway(identity) {
      await options.gateway.stop(identity);
    },
    async clearCredential() {
      await options.pool.clear();
    },
    async startGateway() {
      if (!old) throw new Error("The old gateway identity was not verified.");
      return options.gateway.start(old);
    },
    async verifyDisconnected(_old, next) {
      await options.pool.verify();
      await options.verifyNoCredential?.();
      const current = await options.gateway.current();
      if (!current.running || !current.identity)
        throw new Error("The new gateway process is not running.");
      if (current.identity.pid !== next.pid)
        throw new Error("The gateway identity changed after it started.");
    },
    async openAdmission() {
      await options.admission.openAdmission(owner);
    },
    async recordAudit(outcome) {
      await options.audit.record(outcome, { actorUserId: actor });
    },
  };

  const disconnectOnce = createHermesDisconnect(
    control,
    options.stopRequestTimeoutMs,
  );

  const recovery: HermesBootRecoveryControl = {
    recoverDisconnecting: (finish) =>
      options.admission.recoverDisconnecting(finish),
    async cancelRunsAndApprovals() {
      await options.runs.cancelForDisconnect(await resolveBotIds());
    },
    async stopGateway() {
      const current = await options.gateway.current();
      if (current.running && current.identity)
        await options.gateway.stop(current.identity);
    },
    async clearCredential() {
      await options.pool.clear();
    },
    async startAndVerify() {
      const next = await options.gateway.startStopped();
      await options.pool.verify();
      await options.verifyNoCredential?.();
      const current = await options.gateway.current();
      if (!current.running || !current.identity)
        throw new Error("The new gateway process is not running.");
      if (current.identity.pid !== next.pid)
        throw new Error("The gateway identity changed after it started.");
    },
    async auditRecovery(recoveryOwner) {
      if (
        options.hasRecoveryAudit &&
        (await options.hasRecoveryAudit(recoveryOwner))
      )
        return;
      await options.audit.record("disconnected", {
        recovered: true,
        recoveryOwner,
      });
    },
  };

  return {
    /** A Hermes run is admitted only while the fence is open; hold it through bridge acceptance. */
    admitted<T>(work: () => Promise<T>): Promise<T> {
      return options.admission.withAdmission(work);
    },
    /**
     * First finish a fence an earlier attempt left closed. This is the live counterpart of boot
     * recovery: a failed logout left admission closed, and a retry must be able to finish it
     * rather than being rejected forever with "already being disconnected".
     */
    async disconnect(actorUserId: string): Promise<{ connected: false }> {
      actor = actorUserId;
      if (await recoverOnBoot()) return { connected: false };
      owner = "";
      old = undefined;
      active = [];
      await disconnectOnce();
      return { connected: false };
    },
    recover(): Promise<boolean> {
      return recoverOnBoot();
    },
    async close(): Promise<void> {
      await options.admission.close?.();
    },
  };

  function recoverOnBoot(): Promise<boolean> {
    return recoverHermesOnBoot(recovery);
  }
}
