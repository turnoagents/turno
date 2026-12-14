/**
 * Adapted from milind-soni/OpenMausBot PR #8754 (Apache-2.0).
 *
 * Detached background command runner inside the agent's computer sandbox (#770).
 *
 * Runs commands inside the sandbox workspace with the same user, working directory, and sanitized
 * environment as `/exec` (`environmentForCommand` + `egressShellEnvironment`). When a command
 * exceeds `timeoutMs` or is requested with `background: true`, its PID, metadata, and output streams
 * are flushed to disk inside the sandbox (`<workspaceDir>/.turno-jobs/<jobId>/`) before `/exec`
 * responds with `"ainda rodando, veja depois com <id>"`.
 *
 * Ownership is scoped per conversation (`threadId` + `agentId`): another conversation cannot read
 * or stop the job, each conversation has its own active job ceiling, and jobs are terminated when
 * stopped, when the conversation ends/is deleted, when the computer is stopped/reset, or when the
 * job reaches its maximum lifetime.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import {
  hasLinuxProc,
  isProcessAliveAtStartTime,
  listAllMarkedProcesses,
  readLinuxProcStat,
  signalProcessAtStartTime,
  terminateLinuxProcessTree,
  terminateMarkedProcesses,
} from "./process-tree";
import {
  egressShellEnvironment,
  environmentForCommand,
  readCgroupOomKills,
  type ShellResult,
} from "./shell-env";

export const MAX_JOBS_PER_CONVERSATION = 8;
export const MAX_JOBS_PER_COMPUTER = 24;

/** Reads MAX_JOBS_PER_COMPUTER from env, falling back to 24 when unset or invalid. */
export function maxJobsPerComputerFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.MAX_JOBS_PER_COMPUTER?.trim();
  if (!raw || !/^\d+$/.test(raw)) return MAX_JOBS_PER_COMPUTER;
  const parsed = Number.parseInt(raw, 10);
  return parsed >= 1 ? parsed : MAX_JOBS_PER_COMPUTER;
}
export const MAX_JOB_OUTPUT_BYTES = 64 * 1024;
export const HARD_MAX_JOB_OUTPUT_BYTES = 256 * 1024;
export const MAX_JOB_LIFETIME_MS = 2 * 60 * 60_000;
const DEFAULT_TIMEOUT_MS = 120_000;
const MIN_TIMEOUT_MS = 50;
const MAX_TIMEOUT_MS = 600_000;
const KILL_WAIT_TIMEOUT_MS = 2_000;
const KILL_POLL_INTERVAL_MS = 20;
const DEGRADED_JOB_MESSAGE =
  "Stopped, but the job's wrapper was already gone or something survived the kill; a process that cleared its environment may still be running on this computer.";

export type SandboxJobStatus = "running" | "finished" | "stopped" | "timed_out";

export class BackgroundJobNotFoundError extends Error {
  override name = "BackgroundJobNotFoundError";
  constructor(
    message = "No background command with that id exists in this conversation.",
  ) {
    super(message);
  }
}

export class BackgroundJobLimitError extends Error {
  override name = "BackgroundJobLimitError";
  constructor(
    maxJobs = MAX_JOBS_PER_CONVERSATION,
    message = `At most ${maxJobs} background commands may run at once in one conversation.`,
  ) {
    super(message);
  }
}

/**
 * Raised when the computer-wide active background job ceiling is reached across all conversations
 * (#775, adapted from OpenMausBot connector/src/jobs.ts MAX_WAITING -> busy, Apache-2.0).
 */
export class BackgroundJobBusyError extends BackgroundJobLimitError {
  override name = "BackgroundJobBusyError";
  readonly code = "busy" as const;
  readonly status = 429 as const;
  readonly maxJobs: number;
  constructor(
    maxJobs = MAX_JOBS_PER_COMPUTER,
    locale: "pt-BR" | "en" = "pt-BR",
  ) {
    super(
      maxJobs,
      locale === "en"
        ? `This computer is busy: at most ${maxJobs} background commands may run at once. Wait for one to finish or stop one before starting another.`
        : `Este computador está ocupado: no máximo ${maxJobs} comandos em segundo plano ao mesmo tempo. Aguarde algum terminar ou pare um antes de iniciar outro.`,
    );
    this.maxJobs = maxJobs;
  }
}

export class BackgroundJobSubreaperUnavailableError extends Error {
  override name = "BackgroundJobSubreaperUnavailableError";
  constructor(
    message = "This computer cannot guarantee that a background command dies with its job: the process subreaper (prctl) is unavailable. The command was not started. Check the container's seccomp profile or libc.",
  ) {
    super(message);
  }
}

export type PersistedJobMeta = {
  jobId: string;
  processId: string;
  pid: number;
  /** Start time (clock ticks) of the wrapper PID, so a recycled PID is never treated as the job. */
  launcherStartTimeTicks?: number;
  /**
   * The runner that owns this job: `${workspaceDir}::${seatId}`. A runner only restores, reports or
   * sweeps its own scope (#770 r4). Absent on metas written before r4.
   */
  scope?: string;
  /** The seat (Bot) this job belongs to. Also written alone so older readers can still filter. */
  seatId?: string;
  command: string;
  threadId: string;
  agentId: string;
  workspaceDir: string;
  status: SandboxJobStatus;
  exitCode: number | null;
  /** The output files reached their byte ceiling and later bytes were discarded. */
  outputTruncated?: boolean;
  stoppedBySignal?: number;
  outOfMemory?: boolean;
  /** The wrapper was already gone or could not be proven to have killed every descendant. */
  degraded?: boolean;
  startedAt: number;
  updatedAt: number;
  endedAt: number | null;
};

export type SandboxExecInput = {
  command: string;
  timeoutMs?: number;
  background?: boolean;
  threadId?: string;
  agentId?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  /** Optional per-call max lifetime override (used by tests and bounded jobs). */
  maxLifetimeMs?: number;
};

export type SandboxExecResult = ShellResult & {
  background?: boolean;
  movedToBackground?: boolean;
  jobId?: string;
  processId?: string;
  pid?: number;
  status?: SandboxJobStatus;
  message?: string;
};

export type SandboxJobStatusResult = {
  jobId: string;
  processId: string;
  pid: number;
  command: string;
  threadId: string;
  agentId: string;
  status: SandboxJobStatus;
  running: boolean;
  exitCode: number | null;
  stoppedBySignal?: number;
  outOfMemory?: boolean;
  /** The job was stopped, but the wrapper was already gone; a cleared-environment child may remain. */
  degraded?: boolean;
  message?: string;
  stdout: string;
  stderr: string;
  truncated: boolean;
  startedAt: number;
  elapsedMs: number;
  endedAt: number | null;
};

export type SandboxJobStopResult = {
  jobId: string;
  processId: string;
  pid: number;
  status: "stopped";
  running: false;
  stopped: true;
  stdout: string;
  stderr: string;
  truncated: boolean;
  /** See `SandboxJobStatusResult.degraded`. */
  degraded?: boolean;
  message?: string;
};

type ActiveJobEntry = {
  meta: PersistedJobMeta;
  jobDir: string;
  stdoutPath: string;
  stderrPath: string;
  metaPath: string;
  child: ChildProcess | null;
  lifetimeTimer?: ReturnType<typeof setTimeout>;
  exitWaiters: Array<() => void>;
};

function conversationKey(threadId: string, agentId: string): string {
  return `${threadId}::${agentId}`;
}

function normalizeScope(
  value: string | undefined,
  fallback = "default",
): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 ? trimmed.slice(0, 200) : fallback;
}

function safeFileSegment(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 120) || "job";
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
  renameSync(tmp, filePath);
}

function readTailBytes(
  filePath: string,
  maxBytes: number,
): { text: string; truncated: boolean } {
  try {
    if (!existsSync(filePath)) return { text: "", truncated: false };
    const size = statSync(filePath).size;
    if (size === 0) return { text: "", truncated: false };
    const raw = readFileSync(filePath);
    if (raw.byteLength <= maxBytes) {
      return { text: raw.toString("utf8"), truncated: false };
    }
    return {
      text: raw.subarray(raw.byteLength - maxBytes).toString("utf8"),
      truncated: true,
    };
  } catch {
    return { text: "", truncated: false };
  }
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    // A zombie answers kill(pid, 0) but is not running; production s6 reaps it, and treating it as
    // dead here keeps stop/status from waiting forever in test containers whose PID 1 does not.
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const state = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0];
    if (state === "Z") return false;
  } catch {
    // No /proc on macOS; fall through to the signal check.
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    return code === "EPERM";
  }
}

function signalProcessGroup(pid: number, sig: NodeJS.Signals): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    process.kill(-pid, sig);
  } catch {
    // Process may not be a group leader or may have already exited.
  }
  try {
    process.kill(pid, sig);
  } catch {
    // Already exited.
  }
}

/**
 * Every job carries `TURNO_JOB_ID` in its environment as a second net for restarts, when the
 * wrapper that made itself a subreaper is already gone. The primary death mechanism is the tree
 * rooted at the wrapper (see process-tree.ts), which survives `setsid`, double forks and `env -i`.
 */
function jobProcessAlive(meta: PersistedJobMeta): boolean {
  if (hasLinuxProc()) {
    // A job without a recorded start time cannot prove the PID is still its own (PID reuse).
    if (typeof meta.launcherStartTimeTicks !== "number") return false;
    return isProcessAliveAtStartTime(meta.pid, meta.launcherStartTimeTicks);
  }
  return isProcessAlive(meta.pid);
}

async function terminateMarkedProcessesAndWait(
  jobId: string,
  scope: string,
  minStartTime?: number,
): Promise<{ remaining: number }> {
  if (!jobId) return { remaining: 0 };
  return await terminateMarkedProcesses(jobId, {
    scope,
    ...(typeof minStartTime === "number" ? { minStartTime } : {}),
    timeoutMs: KILL_WAIT_TIMEOUT_MS,
  });
}

async function terminateProcessGroupAndWait(
  pid: number,
  child: ChildProcess | null,
  jobId: string | undefined,
  scope: string,
  launcherStartTimeTicks?: number,
): Promise<{ degraded: boolean; remaining: number }> {
  if (!Number.isInteger(pid) || pid <= 0)
    return { degraded: false, remaining: 0 };
  if (hasLinuxProc()) {
    // Kill the whole tree rooted at the wrapper (subreaper), leaves first, wrapper last.
    const tree = await terminateLinuxProcessTree(pid, {
      ...(typeof launcherStartTimeTicks === "number"
        ? { expectedStartTime: launcherStartTimeTicks }
        : {}),
    });
    let remaining = 0;
    if (jobId) {
      // Second net: marker-carrying processes whose wrapper was already gone.
      remaining = (
        await terminateMarkedProcessesAndWait(
          jobId,
          scope,
          launcherStartTimeTicks,
        )
      ).remaining;
    }
    return {
      degraded: tree.timedOut || remaining > 0,
      remaining,
    };
  }
  const marked = jobId
    ? await terminateMarkedProcessesAndWait(
        jobId,
        scope,
        launcherStartTimeTicks,
      )
    : { remaining: 0 };
  signalProcessGroup(pid, "SIGTERM");
  const gentleDeadline = Date.now() + 150;
  while (Date.now() < gentleDeadline && isProcessAlive(pid)) {
    await new Promise((resolve) => setTimeout(resolve, KILL_POLL_INTERVAL_MS));
  }
  if (isProcessAlive(pid)) {
    signalProcessGroup(pid, "SIGKILL");
    try {
      child?.kill("SIGKILL");
    } catch {
      // Ignore.
    }
  }
  const hardDeadline = Date.now() + KILL_WAIT_TIMEOUT_MS;
  while (Date.now() < hardDeadline && isProcessAlive(pid)) {
    await new Promise((resolve) => setTimeout(resolve, KILL_POLL_INTERVAL_MS));
  }
  return {
    degraded: marked.remaining > 0 || isProcessAlive(pid),
    remaining: marked.remaining,
  };
}

export type ComputerJobSlot = {
  jobId: string;
  scope: string;
  isAlive: () => boolean;
};

/**
 * Process-wide registry of live and reserved background jobs across every seat on one computer
 * (#775). Reserving a slot is synchronous so parallel bursts cannot slip past the ceiling.
 */
export function createComputerJobRegistry() {
  const slots = new Map<string, ComputerJobSlot>();

  function prune(): void {
    for (const [id, slot] of slots.entries()) {
      if (!slot.isAlive()) slots.delete(id);
    }
  }

  return {
    tryReserve(slot: ComputerJobSlot, maxJobsPerComputer: number): boolean {
      prune();
      if (slots.size >= maxJobsPerComputer) return false;
      slots.set(slot.jobId, slot);
      return true;
    },
    registerRestored(slot: ComputerJobSlot): void {
      prune();
      if (slot.isAlive()) slots.set(slot.jobId, slot);
    },
    release(jobId: string): void {
      slots.delete(jobId);
    },
    count(): number {
      prune();
      return slots.size;
    },
  };
}

export type ComputerJobRegistry = ReturnType<typeof createComputerJobRegistry>;

const defaultComputerJobRegistry = createComputerJobRegistry();

export function createSandboxBackgroundJobRunner(options: {
  workspaceDir: string;
  /**
   * The seat this runner serves (the Bot, or person~Bot on a shared computer). Every job it starts,
   * restores, reports or sweeps is scoped to this seat and workspace; it never touches another
   * seat's jobs (#770 r4).
   */
  seatId?: string;
  sourceEnv?: NodeJS.ProcessEnv;
  extraEnv?: () => Record<string, string>;
  maxJobsPerConversation?: number;
  maxJobsPerComputer?: number;
  /** Shared computer-wide job registry across all seats in this process (#775). */
  computerRegistry?: ComputerJobRegistry;
  locale?: "pt-BR" | "en";
  maxJobLifetimeMs?: number;
  maxOutputBytes?: number;
  jobsSubdir?: string;
  bash?: string;
  oomKills?: () => number | null;
  now?: () => number;
}) {
  const { workspaceDir } = options;
  const seatId = normalizeScope(options.seatId, "default");
  const jobScope = `${workspaceDir}::${seatId}`;
  const sourceEnv = options.sourceEnv ?? process.env;
  const maxJobsPerConversation =
    options.maxJobsPerConversation ?? MAX_JOBS_PER_CONVERSATION;
  const maxJobsPerComputer =
    options.maxJobsPerComputer ?? maxJobsPerComputerFromEnv(sourceEnv);
  const computerRegistry =
    options.computerRegistry ?? defaultComputerJobRegistry;
  const locale: "pt-BR" | "en" =
    options.locale ??
    (sourceEnv.COMPUTER_LOCALE?.toLowerCase().startsWith("en")
      ? "en"
      : "pt-BR");
  const defaultMaxLifetimeMs = options.maxJobLifetimeMs ?? MAX_JOB_LIFETIME_MS;
  const defaultMaxOutputBytes = options.maxOutputBytes ?? MAX_JOB_OUTPUT_BYTES;
  const clock = options.now ?? Date.now;
  const oomKills = options.oomKills ?? readCgroupOomKills;
  const jobsRoot = join(workspaceDir, options.jobsSubdir ?? ".turno-jobs");

  const jobs = new Map<string, ActiveJobEntry>();
  const reservedByConversation = new Map<string, Set<string>>();

  function countReservedForConversation(convKey: string): number {
    return reservedByConversation.get(convKey)?.size ?? 0;
  }

  function addConversationReservation(convKey: string, jobId: string): void {
    let set = reservedByConversation.get(convKey);
    if (!set) {
      set = new Set<string>();
      reservedByConversation.set(convKey, set);
    }
    set.add(jobId);
  }

  function removeConversationReservation(convKey: string, jobId: string): void {
    const set = reservedByConversation.get(convKey);
    if (!set) return;
    set.delete(jobId);
    if (set.size === 0) reservedByConversation.delete(convKey);
  }

  /**
   * The wrapper writes this file after it has marked itself a child subreaper and before it starts
   * the shell. The runner reads the value; a missing or false report is a hard failure, never a
   * silent degradation (#770 r4, P2-ffi).
   */
  async function waitForWrapperInfo(
    path: string,
    timeoutMs: number,
  ): Promise<{ subreaper?: boolean } | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        if (existsSync(path)) {
          return JSON.parse(readFileSync(path, "utf8")) as {
            subreaper?: boolean;
          };
        }
      } catch {
        return null;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return null;
  }

  /**
   * A job belongs to this runner only when its meta carries exactly this scope. There is no
   * compatibility path for older metas: background jobs never shipped before r1, and a meta without
   * scope/start time cannot prove which process is its (#770 r5).
   */
  function belongsToRunner(meta: PersistedJobMeta): boolean {
    return Boolean(meta.scope) && meta.scope === jobScope;
  }

  function ensureJobsRoot(): void {
    mkdirSync(jobsRoot, { recursive: true, mode: 0o700 });
  }

  function persistMeta(entry: ActiveJobEntry): void {
    entry.meta.updatedAt = clock();
    try {
      mkdirSync(entry.jobDir, { recursive: true, mode: 0o700 });
      writeJsonAtomic(entry.metaPath, entry.meta);
    } catch {
      // If the workspace was wiped during reset, ignore disk write failure.
    }
  }

  function armLifetime(
    entry: ActiveJobEntry,
    lifetimeMs = defaultMaxLifetimeMs,
  ): void {
    if (entry.lifetimeTimer) clearTimeout(entry.lifetimeTimer);
    const remaining = lifetimeMs - Math.max(0, clock() - entry.meta.startedAt);
    if (remaining <= 0) {
      void stopEntry(entry, "timed_out");
      return;
    }
    entry.lifetimeTimer = setTimeout(() => {
      void stopEntry(entry, "timed_out");
    }, remaining);
    (entry.lifetimeTimer as { unref?: () => void }).unref?.();
  }

  /**
   * Reload the jobs written inside the sandbox before an agent-computer restart. A detached child
   * survives its parent, so stop/reset and conversation cleanup must find it from disk, not only
   * from this process's map.
   */
  function restoreJobsFromDisk(): void {
    if (!existsSync(jobsRoot)) return;
    let entries: string[] = [];
    try {
      entries = readdirSync(jobsRoot);
    } catch {
      return;
    }
    for (const name of entries) {
      const jobDir = join(jobsRoot, name);
      const metaPath = join(jobDir, "meta.json");
      if (!existsSync(metaPath)) continue;
      try {
        const meta = JSON.parse(
          readFileSync(metaPath, "utf8"),
        ) as PersistedJobMeta;
        if (!meta?.jobId || jobs.has(meta.jobId)) continue;
        if (
          !meta.scope ||
          (hasLinuxProc() && typeof meta.launcherStartTimeTicks !== "number")
        ) {
          // No published build ever wrote this shape (the feature is new). Do not adopt it and do
          // not signal its PID: discard the journal. A child without a marker is not attributable
          // without cgroup/PID namespace.
          console.error(
            JSON.stringify({
              type: "background-job-meta-discarded",
              jobId: meta.jobId,
              scope: jobScope,
              reason: !meta.scope ? "missing-scope" : "missing-start-time",
            }),
          );
          try {
            rmSync(jobDir, { recursive: true, force: true });
          } catch {
            // Ignore.
          }
          continue;
        }
        if (!belongsToRunner(meta)) continue;
        if (
          meta.status === "running" &&
          (!Number.isInteger(meta.pid) ||
            meta.pid <= 0 ||
            !jobProcessAlive(meta))
        ) {
          meta.status = "finished";
          meta.endedAt = meta.endedAt ?? clock();
          // The wrapper died without a recorded stop; a child that cleared its environment may
          // have been reparented away. Status must not claim a clean death (#770 r4).
          meta.degraded = true;
          writeJsonAtomic(metaPath, meta);
        }
        const entry: ActiveJobEntry = {
          meta,
          jobDir,
          stdoutPath: join(jobDir, "stdout.log"),
          stderrPath: join(jobDir, "stderr.log"),
          metaPath,
          child: null,
          exitWaiters: [],
        };
        jobs.set(meta.jobId, entry);
        if (meta.status === "running") {
          computerRegistry.registerRestored({
            jobId: meta.jobId,
            scope: jobScope,
            isAlive: () =>
              entry.meta.status === "running" &&
              (entry.child !== null ||
                (entry.meta.pid > 0 && jobProcessAlive(entry.meta))),
          });
          armLifetime(entry);
        }
      } catch {
        // Malformed metadata is ignored; it cannot own a live process we can trust.
      }
    }
  }

  function activeJobsOnComputer(): ActiveJobEntry[] {
    const active: ActiveJobEntry[] = [];
    for (const entry of jobs.values()) {
      if (entry.meta.status !== "running") continue;
      if (
        entry.meta.pid > 0 &&
        !jobProcessAlive(entry.meta) &&
        entry.child === null
      ) {
        entry.meta.status = "finished";
        entry.meta.endedAt = entry.meta.endedAt ?? clock();
        persistMeta(entry);
        continue;
      }
      active.push(entry);
    }
    return active;
  }

  function activeJobsForConversation(
    threadId: string,
    agentId: string,
  ): ActiveJobEntry[] {
    const key = conversationKey(threadId, agentId);
    const active: ActiveJobEntry[] = [];
    for (const entry of jobs.values()) {
      if (
        conversationKey(entry.meta.threadId, entry.meta.agentId) === key &&
        entry.meta.status === "running"
      ) {
        if (
          entry.meta.pid > 0 &&
          !jobProcessAlive(entry.meta) &&
          entry.child === null
        ) {
          entry.meta.status = "finished";
          entry.meta.endedAt = entry.meta.endedAt ?? clock();
          persistMeta(entry);
          continue;
        }
        active.push(entry);
      }
    }
    return active;
  }

  function lookupOwnedJob(
    jobId: string,
    threadId: string,
    agentId: string,
  ): ActiveJobEntry {
    const cleanId = jobId.trim();
    if (!cleanId) throw new BackgroundJobNotFoundError();
    let entry = jobs.get(cleanId);
    if (!entry) {
      // Check on-disk journal inside the sandbox in case the process restarted.
      const candidateDir = join(jobsRoot, safeFileSegment(cleanId));
      const metaPath = join(candidateDir, "meta.json");
      if (existsSync(metaPath)) {
        try {
          const parsed = JSON.parse(
            readFileSync(metaPath, "utf8"),
          ) as PersistedJobMeta;
          if (parsed && parsed.jobId === cleanId && belongsToRunner(parsed)) {
            if (parsed.status === "running" && !jobProcessAlive(parsed)) {
              parsed.status = "finished";
              parsed.endedAt = parsed.endedAt ?? clock();
              parsed.degraded = true;
            }
            entry = {
              meta: parsed,
              jobDir: candidateDir,
              stdoutPath: join(candidateDir, "stdout.log"),
              stderrPath: join(candidateDir, "stderr.log"),
              metaPath,
              child: null,
              exitWaiters: [],
            };
            jobs.set(cleanId, entry);
          }
        } catch {
          // Malformed metadata on disk behaves as not found.
        }
      }
    }
    if (!entry) throw new BackgroundJobNotFoundError();
    if (entry.meta.threadId !== threadId || entry.meta.agentId !== agentId) {
      throw new BackgroundJobNotFoundError();
    }
    return entry;
  }

  function buildStatusResult(
    entry: ActiveJobEntry,
    maxBytesInput?: number,
  ): SandboxJobStatusResult {
    const requestedMax =
      typeof maxBytesInput === "number" && Number.isFinite(maxBytesInput)
        ? Math.min(
            Math.max(Math.trunc(maxBytesInput), 64),
            HARD_MAX_JOB_OUTPUT_BYTES,
          )
        : defaultMaxOutputBytes;
    const out = readTailBytes(entry.stdoutPath, requestedMax);
    const err = readTailBytes(entry.stderrPath, requestedMax);
    const now = clock();
    const running = entry.meta.status === "running";
    return {
      jobId: entry.meta.jobId,
      processId: entry.meta.jobId,
      pid: entry.meta.pid,
      command: entry.meta.command,
      threadId: entry.meta.threadId,
      agentId: entry.meta.agentId,
      status: entry.meta.status,
      running,
      exitCode: entry.meta.exitCode,
      ...(entry.meta.stoppedBySignal !== undefined
        ? { stoppedBySignal: entry.meta.stoppedBySignal }
        : {}),
      ...(entry.meta.outOfMemory !== undefined
        ? { outOfMemory: entry.meta.outOfMemory }
        : {}),
      ...(entry.meta.degraded
        ? { degraded: true, message: DEGRADED_JOB_MESSAGE }
        : {}),
      stdout: out.text,
      stderr: err.text,
      truncated:
        out.truncated || err.truncated || entry.meta.outputTruncated === true,
      startedAt: entry.meta.startedAt,
      elapsedMs: Math.max(
        0,
        (entry.meta.endedAt ?? now) - entry.meta.startedAt,
      ),
      endedAt: entry.meta.endedAt,
    };
  }

  async function stopEntry(
    entry: ActiveJobEntry,
    nextStatus: "stopped" | "timed_out" = "stopped",
  ): Promise<void> {
    if (entry.lifetimeTimer) {
      clearTimeout(entry.lifetimeTimer);
      entry.lifetimeTimer = undefined;
    }
    const wasRunning = entry.meta.status === "running";
    const wasAlive = jobProcessAlive(entry.meta);
    entry.meta.status = nextStatus;
    const pid = entry.meta.pid;
    const termination = await terminateProcessGroupAndWait(
      pid,
      entry.child,
      entry.meta.jobId,
      jobScope,
      entry.meta.launcherStartTimeTicks,
    );
    entry.child = null;
    entry.meta.status = nextStatus;
    computerRegistry.release(entry.meta.jobId);
    entry.meta.endedAt = entry.meta.endedAt ?? clock();
    entry.meta.stoppedBySignal = entry.meta.stoppedBySignal ?? 9;
    if (
      entry.meta.degraded ||
      (wasRunning && !wasAlive) ||
      termination.degraded
    ) {
      // Honest contract: stop did not see the wrapper alive and cannot attribute every child, or
      // something remained after the kill. Say so instead of claiming a clean stop (#770 r4).
      entry.meta.degraded = true;
    }
    persistMeta(entry);
    const waiters = entry.exitWaiters.splice(0);
    for (const wake of waiters) wake();
  }

  /**
   * The marker net for one job of this runner. Used before deleting a job from disk even when its
   * wrapper is already gone: a `setsid` child carrying the marker outlives a finished job. The
   * scope is required, so a forged marker from another seat is never touched (#770 r5).
   */
  async function sweepEntryMarkers(
    entry: ActiveJobEntry,
  ): Promise<{ killed: number; remaining: number }> {
    return await terminateMarkedProcesses(entry.meta.jobId, {
      scope: jobScope,
      ...(typeof entry.meta.launcherStartTimeTicks === "number"
        ? { minStartTime: entry.meta.launcherStartTimeTicks }
        : {}),
      timeoutMs: KILL_WAIT_TIMEOUT_MS,
    });
  }

  function sweepMarkedProcesses() {
    if (!hasLinuxProc()) return;
    /*
     * Declared limitation (#770 r5): a child that cleared its environment (`env -i`) carries neither
     * TURNO_JOB_ID nor TURNO_JOB_SCOPE. While the wrapper is alive the subreaper owns it and the
     * tree kill reaches it. If the wrapper died, this sweep cannot attribute the child; `stop`
     * reports degraded instead of claiming a clean stop. Attributing it would need a writable
     * cgroup or a PID namespace, neither available here.
     */
    for (const proc of listAllMarkedProcesses()) {
      // Only this runner's own scope. A process from another seat, or an old marked process with
      // no scope, is never a target: the sweep must not become a weapon across seats (#770 r4).
      if (proc.scope !== jobScope) continue;
      const known = jobs.get(proc.jobId);
      if (known?.meta.status === "running" && jobProcessAlive(known.meta)) {
        continue;
      }
      if (known?.meta.status === "running") {
        // The wrapper is gone; this marker is an orphan of a job that no longer runs.
        known.meta.status = "finished";
        known.meta.endedAt = known.meta.endedAt ?? clock();
        known.meta.degraded = true;
        persistMeta(known);
      }
      // The start time came from the same /proc read as the marker; re-checked before each signal.
      signalProcessAtStartTime(proc.pid, proc.startTime, "SIGTERM");
      const escalate = setTimeout(() => {
        signalProcessAtStartTime(proc.pid, proc.startTime, "SIGKILL");
      }, 500);
      escalate.unref?.();
    }
  }

  restoreJobsFromDisk();
  sweepMarkedProcesses();

  return {
    async exec(input: SandboxExecInput): Promise<SandboxExecResult> {
      const startedAt = clock();
      const threadId = normalizeScope(input.threadId, "default");
      const agentId = normalizeScope(input.agentId, "default");
      const requestedTimeout =
        typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs)
          ? input.timeoutMs
          : DEFAULT_TIMEOUT_MS;
      const timeoutMs = Math.min(
        Math.max(requestedTimeout, MIN_TIMEOUT_MS),
        MAX_TIMEOUT_MS,
      );
      const maxLifetimeMs =
        typeof input.maxLifetimeMs === "number" &&
        Number.isFinite(input.maxLifetimeMs) &&
        input.maxLifetimeMs > 0
          ? input.maxLifetimeMs
          : defaultMaxLifetimeMs;

      if (input.signal?.aborted) {
        return {
          command: input.command,
          exitCode: -1,
          stdout: "",
          stderr: "",
          truncated: false,
          timedOut: false,
          outOfMemory: false,
          elapsedMs: 0,
        };
      }

      const convKey = conversationKey(threadId, agentId);
      const jobId = `job_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      let entryRef: ActiveJobEntry | null = null;
      let slotReserved = false;
      let slotReleased = false;

      const releaseSlot = () => {
        if (slotReleased) return;
        slotReleased = true;
        removeConversationReservation(convKey, jobId);
        computerRegistry.release(jobId);
      };

      const reserveSlotsSynchronously = () => {
        if (slotReserved) return;
        if (
          activeJobsForConversation(threadId, agentId).length +
            countReservedForConversation(convKey) >=
          maxJobsPerConversation
        ) {
          throw new BackgroundJobLimitError(maxJobsPerConversation);
        }
        const ok = computerRegistry.tryReserve(
          {
            jobId,
            scope: jobScope,
            isAlive: () => {
              if (slotReleased) return false;
              if (!entryRef) return true;
              if (entryRef.meta.status !== "running") return false;
              if (entryRef.child !== null) return true;
              return entryRef.meta.pid > 0 && jobProcessAlive(entryRef.meta);
            },
          },
          maxJobsPerComputer,
        );
        if (!ok) {
          throw new BackgroundJobBusyError(maxJobsPerComputer, locale);
        }
        addConversationReservation(convKey, jobId);
        slotReserved = true;
      };

      if (input.background === true) {
        reserveSlotsSynchronously();
      }

      try {
        ensureJobsRoot();
        const jobDir = join(jobsRoot, jobId);
        mkdirSync(jobDir, { recursive: true, mode: 0o700 });
        const stdoutPath = join(jobDir, "stdout.log");
        const stderrPath = join(jobDir, "stderr.log");
        const metaPath = join(jobDir, "meta.json");
        const readyPath = join(jobDir, "wrapper.json");

        const stdoutFd = openSync(stdoutPath, "w", 0o600);
        const stderrFd = openSync(stderrPath, "w", 0o600);

        const env: Record<string, string> = {
          PAGER: "cat",
          GIT_PAGER: "cat",
          GIT_TERMINAL_PROMPT: "0",
          ...environmentForCommand(sourceEnv, workspaceDir),
          ...egressShellEnvironment(),
          ...(options.extraEnv ? options.extraEnv() : {}),
          ...(input.env ?? {}),
          // Caller env cannot remove the marker; children inherit it through setsid too.
          TURNO_JOB_ID: jobId,
          // Second net for the restart sweep: it only acts on its own workspace+seat (#770 r4).
          TURNO_JOB_SCOPE: jobScope,
        };

        const oomBefore = oomKills();
        const shellPath = options.bash ?? "bash";
        const shellCommand = `${input.command}\n__turno_status=$?\nwait\nexit $__turno_status`;
        // Linux: a per-job subreaper wrapper anchors the whole tree (#770 r3). macOS keeps the
        // previous direct shell + process-group kill.
        const wrapperPath = join(import.meta.dir, "job-wrapper.ts");
        const useWrapper = hasLinuxProc() && existsSync(wrapperPath);
        if (hasLinuxProc() && !useWrapper) {
          console.error(
            JSON.stringify({
              type: "background-job-wrapper-missing",
              jobId,
              scope: jobScope,
            }),
          );
          try {
            closeSync(stdoutFd);
          } catch {
            // Ignore.
          }
          try {
            closeSync(stderrFd);
          } catch {
            // Ignore.
          }
          try {
            rmSync(jobDir, { recursive: true, force: true });
          } catch {
            // Ignore.
          }
          throw new BackgroundJobSubreaperUnavailableError(
            "The job wrapper (job-wrapper.ts) is missing on this computer. The command was not started; reinstall or rebuild the agent computer.",
          );
        }
        let child: ChildProcess;
        try {
          child = spawn(
            useWrapper ? process.execPath : shellPath,
            useWrapper
              ? [
                  wrapperPath,
                  input.background === true ? "tree" : "exit",
                  shellPath,
                  shellCommand,
                  readyPath,
                ]
              : ["--noprofile", "--norc", "-c", shellCommand],
            {
              cwd: workspaceDir,
              env,
              detached: true,
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
        } catch (error) {
          try {
            closeSync(stdoutFd);
          } catch {
            // Ignore.
          }
          try {
            closeSync(stderrFd);
          } catch {
            // Ignore.
          }
          throw error;
        }

        const pid = child.pid ?? -1;
        // Start time of the wrapper: checked before every signal so a recycled PID is never killed.
        const launcherStartTimeTicks = hasLinuxProc()
          ? readLinuxProcStat(pid)?.startTime
          : undefined;

        const meta: PersistedJobMeta = {
          jobId,
          processId: jobId,
          pid,
          ...(typeof launcherStartTimeTicks === "number"
            ? { launcherStartTimeTicks }
            : {}),
          scope: jobScope,
          seatId,
          command: input.command,
          threadId,
          agentId,
          workspaceDir,
          status: "running",
          exitCode: null,
          outputTruncated: false,
          startedAt,
          updatedAt: startedAt,
          endedAt: null,
        };

        const entry: ActiveJobEntry = {
          meta,
          jobDir,
          stdoutPath,
          stderrPath,
          metaPath,
          child,
          exitWaiters: [],
        };
        entryRef = entry;

        let exited = false;
        let detachRegistered = false;
        const outputCap = defaultMaxOutputBytes;
        let stdoutBytes = 0;
        let stderrBytes = 0;
        const writeCapped = (
          fd: number,
          chunk: Buffer,
          alreadyWritten: number,
        ): number => {
          if (alreadyWritten >= outputCap) {
            entry.meta.outputTruncated = true;
            return alreadyWritten;
          }
          const slice = chunk.subarray(0, outputCap - alreadyWritten);
          if (slice.byteLength > 0) {
            try {
              writeSync(fd, slice);
            } catch {
              // The workspace may have been wiped by a reset.
            }
          }
          const next = alreadyWritten + slice.byteLength;
          if (next >= outputCap) entry.meta.outputTruncated = true;
          return next;
        };
        child.stdout?.on("data", (chunk: Buffer) => {
          stdoutBytes = writeCapped(stdoutFd, chunk, stdoutBytes);
        });
        child.stderr?.on("data", (chunk: Buffer) => {
          stderrBytes = writeCapped(stderrFd, chunk, stderrBytes);
        });

        child.on("close", (code, signalName) => {
          try {
            closeSync(stdoutFd);
          } catch {
            // Ignore.
          }
          try {
            closeSync(stderrFd);
          } catch {
            // Ignore.
          }
          exited = true;
          entry.child = null;
          if (entry.lifetimeTimer) {
            clearTimeout(entry.lifetimeTimer);
            entry.lifetimeTimer = undefined;
          }
          const oomAfter = oomKills();
          const signalNumber =
            signalName === "SIGKILL"
              ? 9
              : signalName === "SIGTERM"
                ? 15
                : signalName === "SIGINT"
                  ? 2
                  : typeof code === "number" && code > 128
                    ? code - 128
                    : undefined;
          const exitCode =
            typeof code === "number"
              ? code
              : signalNumber !== undefined
                ? 128 + signalNumber
                : -1;
          const outOfMemory =
            signalNumber === 9 &&
            oomBefore !== null &&
            oomAfter !== null &&
            oomAfter > oomBefore;

          if (entry.meta.status === "running") {
            entry.meta.status = "finished";
            // A signal closed a job nobody asked to stop: its wrapper died (possibly from inside the
            // command), so an env-cleared child may have escaped. Mark it degraded.
            if (signalNumber !== undefined) entry.meta.degraded = true;
          }
          entry.meta.exitCode = exitCode;
          if (signalNumber !== undefined) {
            entry.meta.stoppedBySignal = signalNumber;
          }
          entry.meta.outOfMemory = outOfMemory;
          entry.meta.endedAt = clock();
          releaseSlot();
          if (detachRegistered) {
            persistMeta(entry);
          }
          const waiters = entry.exitWaiters.splice(0);
          for (const wake of waiters) wake();
        });

        if (useWrapper) {
          const wrapperInfo = await waitForWrapperInfo(readyPath, 5_000);
          if (wrapperInfo?.subreaper !== true) {
            console.error(
              JSON.stringify({
                type: "background-job-subreaper-unavailable",
                jobId,
                scope: jobScope,
                reason: wrapperInfo
                  ? "the wrapper reported subreaper=false"
                  : "the wrapper did not report its subreaper state",
              }),
            );
            await terminateLinuxProcessTree(pid, {
              ...(typeof launcherStartTimeTicks === "number"
                ? { expectedStartTime: launcherStartTimeTicks }
                : {}),
            });
            try {
              child.kill("SIGKILL");
            } catch {
              // Already gone.
            }
            try {
              closeSync(stdoutFd);
            } catch {
              // Ignore.
            }
            try {
              closeSync(stderrFd);
            } catch {
              // Ignore.
            }
            try {
              rmSync(jobDir, { recursive: true, force: true });
            } catch {
              // Ignore.
            }
            throw new BackgroundJobSubreaperUnavailableError();
          }
        }

        const promoteToBackground = async (): Promise<SandboxExecResult> => {
          if (!slotReserved) {
            try {
              reserveSlotsSynchronously();
            } catch (error) {
              if (hasLinuxProc()) {
                await terminateLinuxProcessTree(pid, {
                  ...(typeof launcherStartTimeTicks === "number"
                    ? { expectedStartTime: launcherStartTimeTicks }
                    : {}),
                });
              } else {
                signalProcessGroup(pid, "SIGKILL");
              }
              try {
                rmSync(jobDir, { recursive: true, force: true });
              } catch {
                // Ignore.
              }
              throw error;
            }
          }
          detachRegistered = true;
          if (useWrapper && input.background !== true) {
            // The wrapper's ready file was read and validated before the shell started, so the
            // SIGUSR1 handler exists; switch it to tree mode for the promoted job.
            try {
              process.kill(pid, "SIGUSR1");
            } catch {
              // The shell may have just exited; the normal close path handles it.
            }
          }
          // Let the first stream chunks reach the capped files before the response/pause.
          await new Promise((resolve) => setTimeout(resolve, 10));
          jobs.set(jobId, entry);
          removeConversationReservation(convKey, jobId);
          // Write PID, metadata, and current output to disk inside the sandbox BEFORE responding.
          persistMeta(entry);
          child.unref();
          (child.stdout as unknown as { unref?: () => void } | null)?.unref?.();
          (child.stderr as unknown as { unref?: () => void } | null)?.unref?.();

          armLifetime(entry, maxLifetimeMs);

          const snapshot = buildStatusResult(entry, defaultMaxOutputBytes);
          return {
            command: input.command,
            exitCode: 0,
            stdout: snapshot.stdout,
            stderr: snapshot.stderr,
            truncated: snapshot.truncated,
            timedOut: false,
            outOfMemory: false,
            elapsedMs: Math.max(0, clock() - startedAt),
            background: true,
            movedToBackground: true,
            jobId,
            processId: jobId,
            pid,
            status: "running",
            message: `ainda rodando, veja depois com ${jobId}`,
          };
        };

        if (input.background === true) {
          return await promoteToBackground();
        }

        // Foreground wait up to timeoutMs; if still running at timeoutMs, promote to background job.
        let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
        let abortedByCaller = false;
        const onCallerAbort = () => {
          abortedByCaller = true;
          if (hasLinuxProc()) {
            void terminateLinuxProcessTree(pid, {
              ...(typeof launcherStartTimeTicks === "number"
                ? { expectedStartTime: launcherStartTimeTicks }
                : {}),
            });
          } else {
            signalProcessGroup(pid, "SIGKILL");
          }
        };
        input.signal?.addEventListener("abort", onCallerAbort, { once: true });

        const outcome = await new Promise<"exited" | "timeout">((resolve) => {
          if (exited) {
            resolve("exited");
            return;
          }
          const onExit = () => {
            if (timeoutTimer) clearTimeout(timeoutTimer);
            resolve("exited");
          };
          entry.exitWaiters.push(onExit);
          timeoutTimer = setTimeout(() => {
            entry.exitWaiters = entry.exitWaiters.filter((w) => w !== onExit);
            resolve("timeout");
          }, timeoutMs);
        });

        input.signal?.removeEventListener("abort", onCallerAbort);

        if (outcome === "timeout" && !exited && !abortedByCaller) {
          return await promoteToBackground();
        }

        // Command finished within timeoutMs (or was aborted by caller Stop). A child that left the
        // process group with setsid still carries the marker, so sweep it before returning.
        await terminateMarkedProcessesAndWait(
          jobId,
          jobScope,
          launcherStartTimeTicks,
        );
        const out = readTailBytes(stdoutPath, defaultMaxOutputBytes);
        const err = readTailBytes(stderrPath, defaultMaxOutputBytes);
        try {
          rmSync(jobDir, { recursive: true, force: true });
        } catch {
          // Ignore cleanup failure.
        }

        const exitCode = abortedByCaller ? -1 : (entry.meta.exitCode ?? 0);
        return {
          command: input.command,
          exitCode,
          stdout: out.text,
          stderr: err.text,
          truncated:
            out.truncated ||
            err.truncated ||
            entry.meta.outputTruncated === true,
          timedOut: false,
          outOfMemory: Boolean(entry.meta.outOfMemory),
          ...(!abortedByCaller && entry.meta.stoppedBySignal !== undefined
            ? { stoppedBySignal: entry.meta.stoppedBySignal }
            : {}),
          elapsedMs: Math.max(0, clock() - startedAt),
        };
      } catch (error) {
        releaseSlot();
        throw error;
      }
    },

    async status(input: {
      jobId: string;
      threadId?: string;
      agentId?: string;
      maxBytes?: number;
      waitMs?: number;
      signal?: AbortSignal;
    }): Promise<SandboxJobStatusResult> {
      const threadId = normalizeScope(input.threadId, "default");
      const agentId = normalizeScope(input.agentId, "default");
      const entry = lookupOwnedJob(input.jobId, threadId, agentId);

      const waitMs =
        typeof input.waitMs === "number" &&
        Number.isFinite(input.waitMs) &&
        input.waitMs > 0
          ? Math.min(Math.trunc(input.waitMs), 30_000)
          : 0;

      if (waitMs > 0 && entry.meta.status === "running") {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            entry.exitWaiters = entry.exitWaiters.filter((w) => w !== wake);
            resolve();
          }, waitMs);
          const wake = () => {
            clearTimeout(timer);
            resolve();
          };
          entry.exitWaiters.push(wake);
          input.signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              entry.exitWaiters = entry.exitWaiters.filter((w) => w !== wake);
              resolve();
            },
            { once: true },
          );
        });
      }

      if (
        entry.meta.status === "running" &&
        entry.meta.pid > 0 &&
        !jobProcessAlive(entry.meta) &&
        entry.child === null
      ) {
        entry.meta.status = "finished";
        entry.meta.endedAt = entry.meta.endedAt ?? clock();
        persistMeta(entry);
      }

      return buildStatusResult(entry, input.maxBytes);
    },

    async stop(input: {
      jobId: string;
      threadId?: string;
      agentId?: string;
      maxBytes?: number;
    }): Promise<SandboxJobStopResult> {
      const threadId = normalizeScope(input.threadId, "default");
      const agentId = normalizeScope(input.agentId, "default");
      const entry = lookupOwnedJob(input.jobId, threadId, agentId);

      await stopEntry(entry, "stopped");
      const snapshot = buildStatusResult(entry, input.maxBytes);
      return {
        jobId: entry.meta.jobId,
        processId: entry.meta.jobId,
        pid: entry.meta.pid,
        status: "stopped",
        running: false,
        stopped: true,
        stdout: snapshot.stdout,
        stderr: snapshot.stderr,
        truncated: snapshot.truncated,
        ...(entry.meta.degraded
          ? {
              degraded: true,
              message: DEGRADED_JOB_MESSAGE,
            }
          : {}),
      };
    },

    async cleanupConversation(input: {
      threadId: string;
      agentId?: string;
    }): Promise<{ stoppedJobIds: string[]; count: number; degraded: boolean }> {
      const threadId = normalizeScope(input.threadId, "");
      if (!threadId) return { stoppedJobIds: [], count: 0, degraded: false };
      const agentFilter =
        typeof input.agentId === "string" && input.agentId.trim()
          ? input.agentId.trim()
          : null;

      const matching: ActiveJobEntry[] = [];
      for (const entry of jobs.values()) {
        if (!belongsToRunner(entry.meta)) continue;
        if (entry.meta.threadId !== threadId) continue;
        if (agentFilter && entry.meta.agentId !== agentFilter) continue;
        matching.push(entry);
      }

      const stoppedJobIds: string[] = [];
      let degraded = false;
      for (const entry of matching) {
        const wasActive =
          entry.meta.status === "running" || jobProcessAlive(entry.meta);
        if (wasActive) await stopEntry(entry, "stopped");
        // Every job, including finished and degraded, gets the marker net before its directory is
        // removed: a setsid child can outlive the wrapper and the shell (#770 r5).
        const sweep = await sweepEntryMarkers(entry);
        if (entry.meta.degraded || sweep.remaining > 0) degraded = true;
        if (wasActive || sweep.killed > 0) stoppedJobIds.push(entry.meta.jobId);
        computerRegistry.release(entry.meta.jobId);
        jobs.delete(entry.meta.jobId);
        try {
          rmSync(entry.jobDir, { recursive: true, force: true });
        } catch {
          // Ignore.
        }
      }
      return { stoppedJobIds, count: stoppedJobIds.length, degraded };
    },

    async killAll(): Promise<{ count: number; degraded: boolean }> {
      // Only this seat's jobs. On a shared workspace the map already excludes other seats after
      // the filtered restore; the filter is the second half of the guarantee (#770 r4).
      const entries = [...jobs.values()].filter((entry) =>
        belongsToRunner(entry.meta),
      );
      let count = 0;
      let degraded = false;
      for (const entry of entries) {
        const wasActive =
          entry.meta.status === "running" || jobProcessAlive(entry.meta);
        if (wasActive) await stopEntry(entry, "stopped");
        const sweep = await sweepEntryMarkers(entry);
        if (entry.meta.degraded || sweep.remaining > 0) degraded = true;
        if (wasActive || sweep.killed > 0) count += 1;
        computerRegistry.release(entry.meta.jobId);
        jobs.delete(entry.meta.jobId);
        try {
          rmSync(entry.jobDir, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup.
        }
      }
      return { count, degraded };
    },
  };
}

export type SandboxBackgroundJobRunner = ReturnType<
  typeof createSandboxBackgroundJobRunner
>;
