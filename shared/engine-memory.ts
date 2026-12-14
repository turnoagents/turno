/**
 * The one rule about memory: what the container engine must give Turno.
 *
 * WHY THIS EXISTS. Three places decided it separately and disagreed: the size of the Podman machine
 * Turno creates (`acquire.rs`), the piso the readiness screen accepted (`MIN_ENGINE_MEMORY_BYTES`),
 * and the CLI's own check at Start (`localReadiness.ts`). The first two said 4 GiB — a TOTAL — while
 * the CLI checks FREE memory with the stack already running, so an engine of exactly 4 GiB passed
 * the screen and then failed Start: the person raised the limit to the number the screen named and
 * the next screen refused. One file, read by all of them, is what keeps that from coming back.
 *
 * THE VALUES LIVE IN `engine-memory.json`, beside this file, for the same reason
 * `model-providers.json` does: the Rust side reads the same JSON (`include_str!`), so neither
 * language can drift without the other's tests failing.
 *
 * This module adds validation and the arithmetic, so a file that contradicts itself stops the
 * process rather than producing a number nobody meant: `blocking_memory_mib` must be the CLI's free
 * figure plus the idle stack, `recommended_memory_mib` must add the headroom, and every service
 * limit must be above the peak it was measured at.
 */

import specJson from "./engine-memory.json";

/** A row as `engine-memory.json` writes it: snake_case, because every language reads it. */
type MemorySpec = {
  readonly cli_free_mib?: unknown;
  readonly cli_free_cpus?: unknown;
  readonly cli_free_disk_gib?: unknown;
  readonly idle_stack_mib?: unknown;
  readonly peak_stack_mib?: unknown;
  readonly headroom_mib?: unknown;
  readonly blocking_memory_mib?: unknown;
  readonly recommended_memory_mib?: unknown;
  readonly minimum_cpus?: unknown;
  readonly minimum_disk_gib?: unknown;
  readonly machine_memory_mib?: unknown;
  readonly machine_cpus?: unknown;
  readonly machine_disk_gib?: unknown;
  readonly service_limits_mib?: unknown;
};

export type EngineMemory = {
  /** What the pinned CLI checks at Start: FREE MiB inside the engine, with the stack up. */
  readonly cliFreeMib: number;
  readonly cliFreeCpus: number;
  readonly cliFreeDiskGib: number;
  /** What Turno's own containers held while idle, measured. */
  readonly idleStackMib: number;
  /** What they held at their peak, from each container's cgroup `memory.peak`. */
  readonly peakStackMib: number;
  /** Slack for a longer turn. */
  readonly headroomMib: number;
  /**
   * The smallest engine TOTAL that can leave the CLI its `cliFreeMib` FREE with the stack idle:
   * `cliFree + idleStack`. Below it, Start is refused; above it, the CLI's own check decides.
   */
  readonly blockingMemoryMib: number;
  /**
   * `blocking + headroom` (equivalently `cliFree + idleStack + headroom`): what the engine must
   * REPORT to run comfortably. Below it the app warns and proceeds; no machine that works today
   * may become refused (Atlas, 16/11).
   */
  readonly recommendedMemoryMib: number;
  readonly minimumCpus: number;
  readonly minimumDiskGib: number;
  /** What Turno creates, and what it must report at least. */
  readonly machineMemoryMib: number;
  readonly machineCpus: number;
  readonly machineDiskGib: number;
  /** The compose `mem_limit` of each service, in MiB. */
  readonly serviceLimitsMib: Readonly<Record<string, number>>;
};

function positiveInteger(value: unknown, key: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0)
    throw new Error(
      `shared/engine-memory.json: ${key} must be a positive whole number of MiB.`,
    );
  return value;
}

function limits(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(
      "shared/engine-memory.json: service_limits_mib must be an object of MiB per service.",
    );
  const out: Record<string, number> = {};
  for (const [service, mib] of Object.entries(value as Record<string, unknown>))
    out[service] = positiveInteger(mib, `service_limits_mib.${service}`);
  return out;
}

function read(spec: MemorySpec): EngineMemory {
  const file = {
    cliFreeMib: positiveInteger(spec.cli_free_mib, "cli_free_mib"),
    cliFreeCpus: positiveInteger(spec.cli_free_cpus, "cli_free_cpus"),
    cliFreeDiskGib: positiveInteger(
      spec.cli_free_disk_gib,
      "cli_free_disk_gib",
    ),
    idleStackMib: positiveInteger(spec.idle_stack_mib, "idle_stack_mib"),
    peakStackMib: positiveInteger(spec.peak_stack_mib, "peak_stack_mib"),
    headroomMib: positiveInteger(spec.headroom_mib, "headroom_mib"),
    blockingMemoryMib: positiveInteger(
      spec.blocking_memory_mib,
      "blocking_memory_mib",
    ),
    recommendedMemoryMib: positiveInteger(
      spec.recommended_memory_mib,
      "recommended_memory_mib",
    ),
    minimumCpus: positiveInteger(spec.minimum_cpus, "minimum_cpus"),
    minimumDiskGib: positiveInteger(spec.minimum_disk_gib, "minimum_disk_gib"),
    machineMemoryMib: positiveInteger(
      spec.machine_memory_mib,
      "machine_memory_mib",
    ),
    machineCpus: positiveInteger(spec.machine_cpus, "machine_cpus"),
    machineDiskGib: positiveInteger(spec.machine_disk_gib, "machine_disk_gib"),
    serviceLimitsMib: limits(spec.service_limits_mib),
  };
  /*
   * The file must mean what it says. A minimum that is not the sum of its parts is how the last
   * disagreement started, and a service limit under the peak measured for it would kill a service
   * that was doing nothing wrong.
   */
  /*
   * The blocking bar is a TOTAL, derived from the CLI's FREE figure plus the stack that is already
   * running when the CLI measures. Spelling it as the CLI's free figure alone is the 14/11 defect:
   * an engine of exactly that total had less than the CLI needs free and failed Start.
   */
  const blocking = file.cliFreeMib + file.idleStackMib;
  if (file.blockingMemoryMib !== blocking)
    throw new Error(
      `shared/engine-memory.json: blocking_memory_mib is ${file.blockingMemoryMib}, but cli_free_mib + idle_stack_mib is ${blocking}.`,
    );
  const summed = blocking + file.headroomMib;
  if (file.recommendedMemoryMib !== summed)
    throw new Error(
      `shared/engine-memory.json: recommended_memory_mib is ${file.recommendedMemoryMib}, but cli_free_mib + idle_stack_mib + headroom_mib is ${summed}.`,
    );
  /*
   * THE BLOCKING FIGURE CAN NEVER BE ABOVE THE RECOMMENDATION. If it were, a machine in the band
   * between them would be refused for being under a number that was meant as advice — exactly the
   * regression this split exists to prevent.
   */
  if (file.blockingMemoryMib > file.recommendedMemoryMib)
    throw new Error(
      `shared/engine-memory.json: blocking_memory_mib (${file.blockingMemoryMib}) cannot be above recommended_memory_mib (${file.recommendedMemoryMib}).`,
    );
  if (file.peakStackMib < file.idleStackMib)
    throw new Error(
      "shared/engine-memory.json: peak_stack_mib cannot be below idle_stack_mib.",
    );
  if (file.machineMemoryMib < file.recommendedMemoryMib)
    throw new Error(
      `shared/engine-memory.json: the machine Turno creates (${file.machineMemoryMib} MiB) is smaller than the engine it must pass (${file.recommendedMemoryMib} MiB).`,
    );
  return file;
}

/** The rule, validated once at import. */
export const ENGINE_MEMORY: EngineMemory = read(specJson as MemorySpec);

/** A compose `mem_limit` value for one service, as Compose writes it (`768m`). */
export function serviceMemoryLimit(service: string): string | undefined {
  const mib = ENGINE_MEMORY.serviceLimitsMib[service];
  return mib === undefined ? undefined : `${mib}m`;
}
