import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export type HostBackgroundProcessRecord = {
  processId: string;
  botId: string;
  actorId: string;
  grantId: string;
  pid?: number;
  command?: string;
  output?: string;
  startedAt: number;
};

function safeId(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 120) || "default";
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
  renameSync(tmpPath, filePath);
}

function readJsonFile<T>(filePath: string): T | null {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

/**
 * Durable registry mapping desktop/host `processId` values to (`botId`, `actorId`, `grantId`)
 * across turns and server restarts (#636).
 */
export function createHostBackgroundProcessRegistry(options?: {
  jobsDir?: string;
  now?: () => number;
  /**
   * Stops the OS process behind a record. The broker wires this only when the server and the
   * desktop are the same machine (single-user): a remote server must never signal a PID that lives
   * on the person's Mac, where the desktop's own grant revocation already kills the process group.
   */
  stopProcess?: (pid: number) => void;
}) {
  const clock = options?.now ?? Date.now;
  const jobsDir = options?.jobsDir;
  const records = new Map<string, HostBackgroundProcessRecord>();

  if (jobsDir) {
    mkdirSync(jobsDir, { recursive: true });
    try {
      for (const entry of readdirSync(jobsDir)) {
        if (!entry.endsWith(".json")) continue;
        const parsed = readJsonFile<HostBackgroundProcessRecord>(
          join(jobsDir, entry),
        );
        if (
          parsed &&
          typeof parsed.processId === "string" &&
          typeof parsed.botId === "string" &&
          typeof parsed.actorId === "string" &&
          typeof parsed.grantId === "string"
        ) {
          records.set(parsed.processId, parsed);
        }
      }
    } catch {
      // Ignore unreadable files on startup recovery.
    }
  }

  function recordFilePath(processId: string): string | null {
    if (!jobsDir) return null;
    return join(jobsDir, `${safeId(processId)}.json`);
  }

  function remember(input: {
    processId: string;
    botId: string;
    actorId: string;
    grantId: string;
    pid?: number;
    command?: string;
    output?: string;
  }): HostBackgroundProcessRecord {
    const record: HostBackgroundProcessRecord = {
      ...input,
      startedAt: clock(),
    };
    records.set(record.processId, record);
    const target = recordFilePath(record.processId);
    if (target) {
      try {
        writeJsonAtomic(target, record);
      } catch {
        // Best-effort disk journal.
      }
    }
    return record;
  }

  function forget(processId: string): void {
    const record = records.get(processId);
    if (record?.pid && options?.stopProcess) {
      try {
        options.stopProcess(record.pid);
      } catch {
        // The record is still dropped: the desktop's own revocation is the remote backstop.
      }
    }
    records.delete(processId);
    const target = recordFilePath(processId);
    if (target) {
      try {
        rmSync(target, { force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  }

  function forgetForGrant(grantId: string): void {
    for (const [procId, record] of [...records.entries()]) {
      if (record.grantId === grantId) forget(procId);
    }
  }

  function forgetForActor(actorId: string): void {
    for (const [procId, record] of [...records.entries()]) {
      if (record.actorId === actorId) forget(procId);
    }
  }

  function resolve(
    input: {
      processId: string;
      botId: string;
      actorId: string;
      grantId?: string;
    },
    activeGrants: readonly {
      id: string;
      botId: string;
      actorId: string;
      revoked?: boolean;
    }[],
  ): { grantId: string; botId: string; actorId: string } | null {
    const liveGrants = activeGrants.filter(
      (g) =>
        !g.revoked && g.botId === input.botId && g.actorId === input.actorId,
    );
    const known = records.get(input.processId);
    if (known) {
      if (known.botId !== input.botId || known.actorId !== input.actorId) {
        return null;
      }
      if (!liveGrants.some((g) => g.id === known.grantId)) {
        return null;
      }
      return {
        grantId: known.grantId,
        botId: known.botId,
        actorId: known.actorId,
      };
    }
    if (input.grantId) {
      const matched = liveGrants.find((g) => g.id === input.grantId);
      if (matched) {
        return {
          grantId: matched.id,
          botId: input.botId,
          actorId: input.actorId,
        };
      }
    }
    if (liveGrants.length === 1 && liveGrants[0]) {
      return {
        grantId: liveGrants[0].id,
        botId: input.botId,
        actorId: input.actorId,
      };
    }
    return null;
  }

  function listFor(
    botId: string,
    actorId: string,
    activeGrants: readonly { id: string; revoked?: boolean }[],
  ): HostBackgroundProcessRecord[] {
    const liveIds = new Set(
      activeGrants.filter((g) => !g.revoked).map((g) => g.id),
    );
    return [...records.values()].filter(
      (entry) =>
        entry.botId === botId &&
        entry.actorId === actorId &&
        liveIds.has(entry.grantId),
    );
  }

  function enrichRunCommandResult<T>(
    input: {
      botId: string;
      actorId: string;
      grantId: string;
      command?: string;
      background?: boolean;
    },
    result: T,
  ): T {
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      return result;
    }
    const payload = result as {
      processId?: unknown;
      movedToBackground?: unknown;
      pid?: unknown;
      output?: unknown;
      message?: unknown;
    };
    if (
      typeof payload.processId !== "string" ||
      payload.processId.length === 0
    ) {
      return result;
    }
    remember({
      processId: payload.processId,
      botId: input.botId,
      actorId: input.actorId,
      grantId: input.grantId,
      ...(typeof payload.pid === "number" ? { pid: payload.pid } : {}),
      ...(input.command ? { command: input.command } : {}),
      ...(typeof payload.output === "string" ? { output: payload.output } : {}),
    });
    return {
      ...payload,
      movedToBackground:
        payload.movedToBackground === true || input.background === true,
      status: "running",
      message:
        typeof payload.message === "string" && payload.message
          ? payload.message
          : `ainda rodando, veja depois com ${payload.processId}`,
    } as T;
  }

  return {
    remember,
    forget,
    forgetForGrant,
    forgetForActor,
    resolve,
    listFor,
    enrichRunCommandResult,
  };
}
