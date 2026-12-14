/**
 * Linux process-tree helpers for #770.
 *
 * WHY. A command can leave its process group (`setsid`), clear its environment (`env -i`) or
 * double-fork, so neither `kill(-pid)` nor an environment marker is enough to prove a background
 * job is dead. The job wrapper is a child subreaper (`prctl(PR_SET_CHILD_SUBREAPER)`), so every
 * orphan is reparented to it; the tree rooted at the wrapper therefore holds the whole job even
 * when descendants change session or environment.
 *
 * WHAT IT DOES NOT DO. Linux only. macOS has no `/proc`; the agent-computer keeps the previous
 * process-group kill there. PIDs are checked against their `/proc/<pid>/stat` start time right
 * before every signal, so a recycled PID is never killed.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";

export type LinuxProcStat = {
  pid: number;
  ppid: number;
  state: string;
  /** Field 22 of /proc/<pid>/stat: clock ticks since boot when the process started. */
  startTime: number;
};

const TERM_GRACE_MS = 200;
const KILL_ROUND_DEADLINE_MS = 3_000;
const POLL_INTERVAL_MS = 20;
const FREEZE_SETTLE_MS = 15;

export function hasLinuxProc(): boolean {
  return process.platform === "linux" && existsSync("/proc/self/stat");
}

export function readLinuxProcStat(pid: number): LinuxProcStat | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const raw = readFileSync(`/proc/${pid}/stat`, "utf8");
    // The command name is in parentheses and may contain spaces or parentheses itself.
    const close = raw.lastIndexOf(")");
    if (close < 0) return null;
    const fields = raw.slice(close + 2).split(" ");
    const startTime = Number(fields[19]);
    return {
      pid,
      state: fields[0] ?? "",
      ppid: Number(fields[1]),
      startTime: Number.isFinite(startTime) ? startTime : -1,
    };
  } catch {
    return null;
  }
}

export function listLinuxProcesses(): Map<number, LinuxProcStat> {
  const table = new Map<number, LinuxProcStat>();
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return table;
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const stat = readLinuxProcStat(Number(entry));
    if (stat) table.set(stat.pid, stat);
  }
  return table;
}

export function isProcessAliveAtStartTime(
  pid: number,
  startTime?: number,
): boolean {
  if (!hasLinuxProc()) return isProcessAliveFallback(pid);
  const stat = readLinuxProcStat(pid);
  if (!stat || stat.state === "Z") return false;
  if (typeof startTime === "number" && startTime >= 0) {
    return stat.startTime === startTime;
  }
  return true;
}

function isProcessAliveFallback(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

function depthUnderRoot(
  pid: number,
  rootPid: number,
  table: Map<number, LinuxProcStat>,
): number | null {
  let current = pid;
  let depth = 0;
  const seen = new Set<number>();
  while (current > 0 && !seen.has(current)) {
    if (current === rootPid) return depth;
    seen.add(current);
    const stat = table.get(current);
    if (!stat) return null;
    current = stat.ppid;
    depth += 1;
  }
  return null;
}

/** Every live (non-zombie) process whose parent chain reaches `rootPid`, deepest first. */
export function descendantsOf(
  rootPid: number,
  table: Map<number, LinuxProcStat> = listLinuxProcesses(),
): Array<LinuxProcStat & { depth: number }> {
  const found: Array<LinuxProcStat & { depth: number }> = [];
  for (const stat of table.values()) {
    if (stat.pid === rootPid || stat.state === "Z") continue;
    const depth = depthUnderRoot(stat.pid, rootPid, table);
    if (depth !== null) found.push({ ...stat, depth });
  }
  return found.sort((a, b) => b.depth - a.depth);
}

function signalVerified(
  pid: number,
  startTime: number,
  signal: NodeJS.Signals,
): boolean {
  const current = readLinuxProcStat(pid);
  if (!current || current.startTime !== startTime || current.state === "Z") {
    return false;
  }
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function signalProcessAtStartTime(
  pid: number,
  startTime: number,
  signal: NodeJS.Signals,
): boolean {
  return signalVerified(pid, startTime, signal);
}

export type TerminateTreeResult = {
  killed: number;
  rootGone: boolean;
  timedOut: boolean;
};

/**
 * Ends the whole tree under `rootPid`: TERM for a short grace period, then freeze (SIGSTOP) every
 * remaining descendant, re-scan for processes forked during the round, and KILL leaves-first. The
 * root is killed last, and only after a final scan found no descendants, so nothing is reparented
 * out of the tree while it is being torn down. Set `killRoot: false` when the caller is the root
 * (the wrapper cleaning up after its command) and only wants the descendants gone.
 */
export async function terminateLinuxProcessTree(
  rootPid: number,
  options: {
    expectedStartTime?: number;
    killRoot?: boolean;
    termGraceMs?: number;
    timeoutMs?: number;
  } = {},
): Promise<TerminateTreeResult> {
  if (!hasLinuxProc() || !Number.isInteger(rootPid) || rootPid <= 0) {
    return { killed: 0, rootGone: false, timedOut: false };
  }
  const killRoot = options.killRoot !== false;
  const termGraceMs = options.termGraceMs ?? TERM_GRACE_MS;
  const deadline = Date.now() + (options.timeoutMs ?? KILL_ROUND_DEADLINE_MS);
  const expected = options.expectedStartTime;
  let killed = 0;

  const rootMatches = (): boolean => {
    const stat = readLinuxProcStat(rootPid);
    if (!stat || stat.state === "Z") return false;
    if (typeof expected === "number" && expected >= 0) {
      return stat.startTime === expected;
    }
    return true;
  };

  if (!rootMatches()) {
    return { killed: 0, rootGone: true, timedOut: false };
  }

  // Graceful first pass: the job gets a chance to flush and exit on its own.
  let descendants = descendantsOf(rootPid);
  for (const proc of descendants) {
    if (signalVerified(proc.pid, proc.startTime, "SIGTERM")) killed += 1;
  }
  if (descendants.length > 0) {
    const graceDeadline = Date.now() + termGraceMs;
    while (Date.now() < graceDeadline) {
      descendants = descendantsOf(rootPid);
      if (descendants.length === 0) break;
      await sleep(POLL_INTERVAL_MS);
    }
  }

  // Deterministic teardown. Freezing prevents new forks while the set is collected; each round
  // catches any process that appeared between the scan and the freeze.
  while (Date.now() < deadline) {
    descendants = descendantsOf(rootPid);
    if (descendants.length === 0) break;
    for (const proc of descendants) {
      signalVerified(proc.pid, proc.startTime, "SIGSTOP");
    }
    await sleep(FREEZE_SETTLE_MS);
    const afterFreeze = descendantsOf(rootPid);
    for (const proc of afterFreeze) {
      signalVerified(proc.pid, proc.startTime, "SIGSTOP");
    }
    await sleep(FREEZE_SETTLE_MS);
    const frozen = descendantsOf(rootPid);
    for (const proc of frozen) {
      if (signalVerified(proc.pid, proc.startTime, "SIGKILL")) killed += 1;
    }
    await sleep(POLL_INTERVAL_MS);
  }

  let timedOut = descendantsOf(rootPid).length > 0;

  if (killRoot && rootMatches()) {
    // Freeze the root last: with no descendants left it has nothing to fork. If a straggler
    // appeared while the tree was being torn down, keep killing it while the root is frozen,
    // then kill the root anyway so a stopped wrapper never lingers.
    try {
      process.kill(rootPid, "SIGSTOP");
    } catch {
      // Already gone.
    }
    const freezeDeadline = Date.now() + 1_000;
    while (Date.now() < freezeDeadline) {
      const stragglers = descendantsOf(rootPid);
      if (stragglers.length === 0) break;
      for (const proc of stragglers) {
        if (signalVerified(proc.pid, proc.startTime, "SIGKILL")) killed += 1;
      }
      await sleep(POLL_INTERVAL_MS);
    }
    if (descendantsOf(rootPid).length > 0) timedOut = true;
    if (rootMatches()) {
      try {
        process.kill(rootPid, "SIGKILL");
        killed += 1;
      } catch {
        // Already gone.
      }
    }
  }

  const rootDeadline = Date.now() + 1_000;
  while (killRoot && Date.now() < rootDeadline && rootMatches()) {
    await sleep(POLL_INTERVAL_MS);
  }

  return {
    killed,
    rootGone: !rootMatches(),
    timedOut: timedOut || descendantsOf(rootPid).length > 0,
  };
}

/** Waits until `rootPid` has no live descendants. Used by the wrapper to keep a job alive. */
export async function waitForTreeExit(
  rootPid: number,
  timeoutMs = Number.POSITIVE_INFINITY,
): Promise<boolean> {
  if (!hasLinuxProc()) return true;
  const deadline = Number.isFinite(timeoutMs) ? Date.now() + timeoutMs : null;
  while (true) {
    if (descendantsOf(rootPid).length === 0) return true;
    if (deadline !== null && Date.now() >= deadline) return false;
    await sleep(50);
  }
}

/** Every live process carrying a job marker, with the start time read in the same pass. */
export type MarkedProcess = {
  pid: number;
  startTime: number;
  jobId: string;
  /** The seat/workspace marker (`TURNO_JOB_SCOPE`). Absent on jobs from before r4. */
  scope?: string;
};

export function listAllMarkedProcesses(): MarkedProcess[] {
  if (!hasLinuxProc()) return [];
  const found: MarkedProcess[] = [];
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return found;
  }
  let unreadable = 0;
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    if (pid === process.pid) continue;
    let parts: string[];
    try {
      parts = readFileSync(`/proc/${entry}/environ`)
        .toString("utf8")
        .split("\0");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      // A process that exited is normal; a restricted /proc is not. Record the second case so a
      // sweep that cannot see a job is not mistaken for a sweep that found nothing (#770 r4).
      if (code === "EACCES" || code === "EPERM") unreadable += 1;
      continue;
    }
    const marker = parts.find((part) => part.startsWith("TURNO_JOB_ID="));
    if (!marker) continue;
    const scope = parts
      .find((part) => part.startsWith("TURNO_JOB_SCOPE="))
      ?.slice("TURNO_JOB_SCOPE=".length);
    const stat = readLinuxProcStat(pid);
    if (!stat || stat.state === "Z") continue;
    found.push({
      pid,
      startTime: stat.startTime,
      jobId: marker.slice("TURNO_JOB_ID=".length),
      ...(scope ? { scope } : {}),
    });
  }
  if (unreadable > 0) {
    console.error(
      JSON.stringify({
        type: "background-job-proc-unreadable",
        count: unreadable,
      }),
    );
  }
  return found;
}

/** PIDs carrying the job marker, with scope. The start time comes from the same /proc read. */
function markedProcessesForJob(
  jobId: string,
): Array<{ pid: number; startTime: number; scope?: string }> {
  if (!jobId) return [];
  return listAllMarkedProcesses()
    .filter((proc) => proc.jobId === jobId)
    .map(({ pid, startTime, scope }) => ({
      pid,
      startTime,
      ...(scope ? { scope } : {}),
    }));
}

/**
 * Kills marker-carrying processes of one job, leaves-first, verifying start time before each
 * signal. Used when the wrapper is already gone (restart, crash) and the tree root cannot be
 * trusted. Processes that cleared the marker (`env -i`) are handled by the subreaper while it is
 * alive; after a crash they are not attributable and are left alone.
 */
export async function terminateMarkedProcesses(
  jobId: string,
  options: { scope?: string; minStartTime?: number; timeoutMs?: number } = {},
): Promise<{ killed: number; remaining: number }> {
  if (!hasLinuxProc() || !jobId) return { killed: 0, remaining: 0 };
  const deadline = Date.now() + (options.timeoutMs ?? 2_000);
  const minStartTime = options.minStartTime;
  // The marker is not enough across seats: a process of another scope that carries the same job id
  // is not this job's (#770 r5). A caller with no scope only matches unscoped processes.
  const scope = options.scope;
  let killed = 0;

  const matching = () =>
    markedProcessesForJob(jobId).filter(
      (proc) =>
        (scope === undefined
          ? proc.scope === undefined
          : proc.scope === scope) &&
        (typeof minStartTime !== "number" || proc.startTime >= minStartTime),
    );

  let current = matching();
  if (current.length === 0) return { killed: 0, remaining: 0 };

  for (const proc of current) {
    if (signalVerified(proc.pid, proc.startTime, "SIGTERM")) killed += 1;
  }
  const graceDeadline = Date.now() + 200;
  while (Date.now() < graceDeadline && matching().length > 0) {
    await sleep(POLL_INTERVAL_MS);
  }
  while (Date.now() < deadline) {
    current = matching();
    if (current.length === 0) break;
    for (const proc of current) {
      if (signalVerified(proc.pid, proc.startTime, "SIGKILL")) killed += 1;
    }
    await sleep(POLL_INTERVAL_MS);
  }
  return { killed, remaining: matching().length };
}
