import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import { type ApprovalGate, currentApprovalContext } from "../approvals/types";
import { type AuditStore, recordAuditEvent } from "../audit";
import { type HostResolver, resolvePublicHost } from "../network/public-host";
import { SECRET_NAME, type SecretStore } from "../secrets/store";
import { readServerGuide, SERVER_GUIDE_TOPICS } from "./guide";
import {
  type AccountServerStore,
  ClaimLimitError,
  normalizeSshHost,
} from "./store";

const execFileAsync = promisify(execFile);

export const SERVERS_REMOVE_REF = "servers/servers_remove";
export const SERVERS_SSH_REF = "servers/servers_run_ssh";

const SSH_HOST_RE = /^[a-zA-Z0-9.-]{1,253}$/;
const SSH_USER_RE = /^[a-z_][a-z0-9_-]{0,31}$/i;
/**
 * Max SSH command length accepted before opening an approval card (#815).
 * Kept strictly below `approvalPreview`'s 2,000-char ceiling so the card never truncates.
 */
const SSH_MAX_COMMAND_CHARS = 1_800;
const SSH_APPROVAL_PREVIEW_CEILING = 1_990;
/** Maximum concurrent running SSH jobs per user account (#815). */
const SSH_MAX_CONCURRENT_JOBS_PER_OWNER = 3;
/** Hard ceiling for long-running SSH commands (e.g. 2-5 min installs) (#815). */
const SSH_MAX_TIMEOUT_MS = 15 * 60_000;
/** How long `servers_run_ssh` waits inline before returning a background `jobId`. */
const SSH_INLINE_WAIT_MS = 15_000;
const SSH_MAX_OUTPUT_CHARS = 8_000;
const SSH_JOB_RETENTION_MS = 30 * 60_000;

const guideParams = z.object({
  topic: z.enum(SERVER_GUIDE_TOPICS).optional(),
  locale: z.enum(["pt-BR", "en"]).optional(),
});

const createCommandParams = z.object({
  name: z.string().trim().max(120).optional(),
});

const statusParams = z.object({
  claim: z.string().trim().max(200).optional(),
  jobId: z.string().trim().max(120).optional(),
  cancelJobId: z.string().trim().max(120).optional(),
});

const removeParams = z.object({
  serverId: z.string().trim().min(1).max(120),
});

const sshParams = z
  .object({
    host: z.string().trim().min(1).max(253),
    user: z.string().trim().min(1).max(32),
    port: z.number().int().min(1).max(65535).optional(),
    secretName: z.string().trim().min(1).max(64),
    command: z.string().trim().min(1).max(4000),
    resetHostKey: z.boolean().optional(),
  })
  .passthrough();

export type SshHostKeyRecord = {
  fingerprint: string;
  knownHostLine: string;
};

export type SshHostKeyStore = {
  getSshHostKey(
    ownerUserId: string,
    host: string,
    port: number,
  ): Promise<SshHostKeyRecord | null>;
  saveSshHostKey(input: {
    ownerUserId: string;
    host: string;
    port: number;
    fingerprint: string;
    knownHostLine: string;
  }): Promise<void>;
};

export type SshRunnerInput = {
  host: string;
  /** Pinned IP address from `resolvePublicHost`, preventing DNS rebinding (#815). */
  resolvedIp: string;
  port: number;
  user: string;
  privateKey: string;
  command: string;
  timeoutMs: number;
  /** Pinned `known_hosts` line when a host key was already recorded for this owner+host+port. */
  pinnedKnownHostLine?: string;
  /** AbortSignal triggered when the user cancels a long-running SSH job. */
  signal?: AbortSignal;
};

export type SshRunnerOutput = {
  exitCode: number;
  stdout: string;
  stderr: string;
  /** Observed host key fingerprint (`SHA256:...`), when probed/verified. */
  hostKeyFingerprint?: string;
  /** Observed `known_hosts` line for pinning on first use. */
  knownHostLine?: string;
};

export type SshRunner = (input: SshRunnerInput) => Promise<SshRunnerOutput>;

export type SshHostKeyScanner = (input: {
  host: string;
  resolvedIp: string;
  port: number;
}) => Promise<SshHostKeyRecord>;

export type ServerToolsOptions = {
  store: AccountServerStore;
  secretStore?: Pick<SecretStore, "materialize">;
  ownerUserId: string;
  botId: string;
  gate?: ApprovalGate;
  origin: string;
  auditStore?: AuditStore;
  redactText?: (text: string) => Promise<string>;
  runSsh?: SshRunner;
  scanHostKey?: SshHostKeyScanner;
  resolveHost?: HostResolver;
  hostKeyStore?: SshHostKeyStore;
  inlineWaitMs?: number;
  maxConcurrentJobs?: number;
};

type SshBackgroundJob = {
  id: string;
  ownerUserId: string;
  host: string;
  user: string;
  port: number;
  hostKeyFingerprint: string | null;
  status: "running" | "done" | "failed" | "cancelled" | "interrupted";
  startedAt: number;
  finishedAt: number | null;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  controller: AbortController;
};

const sshJobs = new Map<string, SshBackgroundJob>();
const memoryHostKeys = new Map<string, SshHostKeyRecord>();

/**
 * Marks all currently running in-memory SSH jobs as `interrupted` (e.g. on server shutdown or
 * restart) so no job appears stuck in `running` forever (#815).
 */
export function markRunningSshJobsInterrupted(): number {
  let count = 0;
  const now = Date.now();
  for (const job of sshJobs.values()) {
    if (job.status === "running") {
      job.status = "interrupted";
      job.finishedAt = now;
      job.stderr = job.stderr
        ? `${job.stderr}\nSSH command was interrupted by a server restart.`
        : "SSH command was interrupted by a server restart.";
      job.controller.abort();
      count += 1;
    }
  }
  return count;
}

function fallbackHostKeyStore(): SshHostKeyStore {
  return {
    async getSshHostKey(ownerUserId, host, port) {
      return (
        memoryHostKeys.get(
          `${ownerUserId}:${normalizeSshHost(host)}:${port}`,
        ) ?? null
      );
    },
    async saveSshHostKey(input) {
      memoryHostKeys.set(
        `${input.ownerUserId}:${normalizeSshHost(input.host)}:${input.port}`,
        {
          fingerprint: input.fingerprint,
          knownHostLine: input.knownHostLine,
        },
      );
    },
  };
}

function resolveHostKeyStore(options: {
  store: AccountServerStore;
  hostKeyStore?: SshHostKeyStore;
}): SshHostKeyStore {
  if (options.hostKeyStore) return options.hostKeyStore;
  const candidate = options.store as Partial<SshHostKeyStore>;
  if (
    typeof candidate.getSshHostKey === "function" &&
    typeof candidate.saveSshHostKey === "function"
  ) {
    return candidate as SshHostKeyStore;
  }
  return fallbackHostKeyStore();
}

function pruneExpiredJobs(now = Date.now()) {
  for (const [id, job] of sshJobs) {
    if (
      job.finishedAt !== null &&
      now - job.finishedAt > SSH_JOB_RETENTION_MS
    ) {
      sshJobs.delete(id);
    }
  }
}

function looksLikePrivateKey(value: string): boolean {
  return /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(value);
}

function truncateOutput(text: string): string {
  if (text.length <= SSH_MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, SSH_MAX_OUTPUT_CHARS)}\n… [truncated]`;
}

/**
 * Formats the FULL command for the approval card without truncating (#815).
 * Makes newlines, tabs, ASCII control characters, and Unicode bidirectional control characters
 * explicitly visible so hidden payloads can never be smuggled past the approver.
 */
function formatCommandForApproval(command: string): string {
  let out = "";
  for (const ch of command) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === "\\") {
      // Escape literal backslashes first so a real newline (`\n`) and a literal `\n` (`\\n`)
      // are always unambiguously distinct on the approval card (#815).
      out += "\\\\";
    } else if (ch === "\n") {
      out += "\\n";
    } else if (ch === "\r") {
      out += "\\r";
    } else if (ch === "\t") {
      out += "\\t";
    } else if (code < 0x20 || code === 0x7f) {
      out += `\\x${code.toString(16).padStart(2, "0")}`;
    } else if (
      code === 0x061c ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x2060 && code <= 0x2064) ||
      code === 0xfeff ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      out += `\\u${code.toString(16).padStart(4, "0")}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function hashCommand(command: string): string {
  return createHash("sha256").update(command).digest("hex");
}

function stripSecrets(text: string, secretValue: string): string {
  if (!secretValue || !text) return text;
  // Compare whitespace-normalized forms first to catch rewrapped (`fold -w 32`) or partial key
  // material and drop the entire output if any key chunk leaked (#815).
  const flatText = text.replace(/\s+/g, "");
  const flatSecret = secretValue.replace(/\s+/g, "");
  const redacted = "[REDACTED] SSH private key material detected in output";
  if (flatSecret.length >= 20 && flatText.includes(flatSecret)) {
    return redacted;
  }
  const keyBodyLines = secretValue
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("-----"));
  const flatBody = keyBodyLines.join("").replace(/\s+/g, "");
  if (flatBody.length >= 20) {
    if (flatText.includes(flatBody)) {
      return redacted;
    }
    const chunkSize = 20;
    const step = 10;
    for (
      let offset = 0;
      offset + chunkSize <= flatBody.length;
      offset += step
    ) {
      if (flatText.includes(flatBody.slice(offset, offset + chunkSize))) {
        return redacted;
      }
    }
    if (flatText.includes(flatBody.slice(-chunkSize))) {
      return redacted;
    }
  }
  let result = text.split(secretValue).join("[REDACTED]");
  for (const line of secretValue.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length >= 16) {
      result = result.split(trimmed).join("[REDACTED]");
    }
  }
  return result;
}

function sshChildEnv(homeDir: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/local/bin",
    HOME: homeDir,
    LANG: "C.UTF-8",
    SSH_AUTH_SOCK: "",
  };
}

function computeHostKeyFingerprint(keyBase64: string): string {
  const digest = createHash("sha256")
    .update(Buffer.from(keyBase64, "base64"))
    .digest("base64")
    .replace(/=+$/, "");
  return `SHA256:${digest}`;
}

async function defaultScanHostKey(input: {
  host: string;
  resolvedIp: string;
  port: number;
}): Promise<SshHostKeyRecord> {
  const dir = await mkdtemp(join(tmpdir(), "turno-keyscan-"));
  try {
    await chmod(dir, 0o700);
    const { stdout } = await execFileAsync(
      "ssh-keyscan",
      [
        "-T",
        "10",
        "-p",
        String(input.port),
        "-t",
        "ed25519,rsa,ecdsa",
        input.resolvedIp,
      ],
      {
        timeout: 12_000,
        maxBuffer: 256 * 1024,
        env: sshChildEnv(dir),
      },
    );
    const line = String(stdout)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith("#"));
    if (!line) {
      throw new Error(
        `Could not read SSH host key from ${input.host}:${input.port}.`,
      );
    }
    const parts = line.split(/\s+/);
    const keyType = parts[1];
    const keyBase64 = parts[2];
    if (!keyType || !keyBase64) {
      throw new Error(
        `Malformed SSH host key returned by ${input.host}:${input.port}.`,
      );
    }
    return {
      fingerprint: computeHostKeyFingerprint(keyBase64),
      // `HostKeyAlias` is looked up as written, without the port, whatever port the server uses.
      knownHostLine: `${normalizeSshHost(input.host)} ${keyType} ${keyBase64}`,
    };
  } catch (error) {
    const err = error as { code?: string; message?: string };
    if (err.code === "ENOENT") {
      throw new Error(
        "SSH client binary ('ssh-keyscan'/'ssh') is not installed on this server. Install openssh-client to run SSH commands.",
      );
    }
    throw error;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function defaultRunSsh(input: SshRunnerInput): Promise<SshRunnerOutput> {
  const dir = await mkdtemp(join(tmpdir(), "turno-ssh-"));
  const keyPath = join(dir, "id_key");
  const knownHostsPath = join(dir, "known_hosts");
  try {
    await chmod(dir, 0o700);
    const normalisedKey = input.privateKey.endsWith("\n")
      ? input.privateKey
      : `${input.privateKey}\n`;
    await writeFile(keyPath, normalisedKey, { mode: 0o600 });
    await chmod(keyPath, 0o600);

    if (input.pinnedKnownHostLine) {
      await writeFile(knownHostsPath, `${input.pinnedKnownHostLine}\n`, {
        mode: 0o600,
      });
    } else {
      await writeFile(knownHostsPath, "", { mode: 0o600 });
    }

    const args = [
      "-i",
      keyPath,
      "-p",
      String(input.port),
      "-o",
      "BatchMode=yes",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      `UserKnownHostsFile=${knownHostsPath}`,
      "-o",
      `HostKeyAlias=${normalizeSshHost(input.host)}`,
      "-o",
      "ConnectTimeout=10",
      "-o",
      "IdentitiesOnly=yes",
      "--",
      // Connect strictly to the pre-resolved IP to prevent DNS rebinding (#815).
      `${input.user}@${input.resolvedIp}`,
      input.command,
    ];

    return await new Promise<SshRunnerOutput>((resolve) => {
      const child = spawn("ssh", args, {
        env: sshChildEnv(dir),
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let settled = false;
      const finish = (output: SshRunnerOutput) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        input.signal?.removeEventListener("abort", onAbort);
        resolve(output);
      };

      const killChild = () => {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }, 1_500);
      };

      const onAbort = () => {
        killChild();
        finish({
          exitCode: 130,
          stdout,
          stderr: stderr || "SSH command cancelled.",
        });
      };

      if (input.signal?.aborted) {
        onAbort();
        return;
      }
      input.signal?.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        killChild();
        finish({
          exitCode: 124,
          stdout,
          stderr:
            stderr ||
            `SSH command timed out after ${Math.round(input.timeoutMs / 1000)} seconds.`,
        });
      }, input.timeoutMs);

      child.stdout?.on("data", (chunk: Buffer) => {
        if (stdout.length < 1024 * 1024) stdout += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderr.length < 1024 * 1024) stderr += chunk.toString("utf8");
      });
      child.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") {
          finish({
            exitCode: 127,
            stdout,
            stderr:
              "SSH client binary ('ssh') is not installed on this server. Install openssh-client to run SSH commands.",
          });
          return;
        }
        finish({
          exitCode: 1,
          stdout,
          stderr: error.message || "SSH command failed to start.",
        });
      });
      child.on("close", (code) => {
        finish({
          exitCode: typeof code === "number" ? code : 1,
          stdout,
          stderr,
        });
      });
    });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function mustAudit(
  auditStore: AuditStore | undefined,
  event: Parameters<typeof recordAuditEvent>[1],
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!auditStore) return { ok: true };
  try {
    await recordAuditEvent(auditStore, event);
    return { ok: true };
  } catch {
    return {
      ok: false,
      error:
        "Refused. Could not write the mandatory audit log before running this action.",
    };
  }
}

async function safeAudit(
  auditStore: AuditStore | undefined,
  event: Parameters<typeof recordAuditEvent>[1],
): Promise<void> {
  if (!auditStore) return;
  await recordAuditEvent(auditStore, event).catch(() => undefined);
}

type ApprovedExecutionOptions = Omit<ServerToolsOptions, "gate" | "origin">;

async function runApprovedRemove(
  rawArgs: unknown,
  options: ApprovedExecutionOptions,
): Promise<string> {
  if (!options.ownerUserId) {
    return "Refused. A signed-in user is required to remove a server.";
  }
  const parsed = removeParams.safeParse(rawArgs);
  if (!parsed.success) {
    return "Refused. A serverId is required.";
  }
  const { serverId } = parsed.data;
  const servers = await options.store.list(options.ownerUserId);
  const targetServer = servers.find((server) => server.id === serverId);
  const targetLabel = targetServer
    ? `${targetServer.name} (${targetServer.address})`
    : serverId;

  const auditBefore = await mustAudit(options.auditStore, {
    eventType: "configuration.changed",
    targetType: "account_server",
    targetId: serverId,
    actorUserId: options.ownerUserId,
    payload: {
      change: "server_remove_attempt",
      target: targetLabel,
      agent: options.botId,
    },
  });
  if (!auditBefore.ok) return auditBefore.error;

  const removed = await options.store.remove(options.ownerUserId, serverId);
  const answer = removed
    ? `Server removed from your account: ${targetLabel}.`
    : `Refused. Server ${serverId} was not found in your account.`;
  await safeAudit(options.auditStore, {
    eventType: "configuration.changed",
    targetType: "account_server",
    targetId: serverId,
    actorUserId: options.ownerUserId,
    payload: {
      change: removed ? "server_removed" : "server_remove_failed",
      removed,
      target: targetLabel,
      agent: options.botId,
    },
  });
  return answer;
}

async function runApprovedSsh(
  rawArgs: unknown,
  options: ApprovedExecutionOptions,
): Promise<string> {
  if (!options.ownerUserId) {
    return "Refused. A signed-in user is required to run SSH commands.";
  }
  const rawObj =
    rawArgs && typeof rawArgs === "object"
      ? (rawArgs as Record<string, unknown>)
      : {};
  if ("password" in rawObj || "privateKey" in rawObj || "key" in rawObj) {
    return "Refused. Plaintext SSH passwords or private keys are never accepted. Store the SSH key in the Vault and pass secretName instead.";
  }
  const parsed = sshParams.safeParse(rawArgs);
  if (!parsed.success) {
    return "Refused. Invalid SSH parameters (host, user, secretName, and command are required).";
  }
  const rawHost = parsed.data.host;
  const { user, secretName, command, resetHostKey } = parsed.data;
  const port = parsed.data.port ?? 22;

  if (!SSH_HOST_RE.test(rawHost) || rawHost.startsWith("-")) {
    return "Refused. Invalid SSH host.";
  }
  const host = normalizeSshHost(rawHost);
  if (!host || host.startsWith("-")) {
    return "Refused. Invalid SSH host.";
  }
  if (!SSH_USER_RE.test(user)) {
    return "Refused. Invalid SSH username.";
  }
  if (!SECRET_NAME.test(secretName)) {
    return "Refused. secretName must be a valid Vault secret name (e.g. VPS_SSH_KEY).";
  }

  const commandSha256 = hashCommand(command);
  const redactedCommand = options.redactText
    ? await options.redactText(command)
    : command;

  const auditRefusal = async (reason: string) => {
    await safeAudit(options.auditStore, {
      eventType: "configuration.changed",
      targetType: "account_server",
      targetId: host,
      actorUserId: options.ownerUserId,
      payload: {
        change: "server_ssh_refused",
        host,
        user,
        port,
        secretName,
        commandSha256,
        command: redactedCommand,
        reason,
        agent: options.botId,
      },
    });
  };

  if (!options.secretStore) {
    const msg =
      "Refused. The Vault secret store is not available on this server.";
    await auditRefusal(msg);
    return msg;
  }

  // 1. Network check: refuse loopback, cloud metadata, and non-public hosts; pin resolved IP (#815).
  // Explicitly disable `OPENBOT_ALLOW_LOOPBACK_MCP` so the MCP dev switch never opens SSH to loopback.
  const resolved = await resolvePublicHost(host, {
    resolve: options.resolveHost,
    allowPrivateHosts: false,
    allowLoopbackMcp: false,
  });
  if (!resolved.ok || resolved.addresses.length === 0) {
    const reason = resolved.ok
      ? "That host name could not be resolved."
      : resolved.reason;
    const msg = `Refused. ${reason}`;
    await auditRefusal(msg);
    return msg;
  }
  const resolvedIp = resolved.addresses[0]?.address;
  if (!resolvedIp) {
    const msg = "Refused. That host name could not be resolved.";
    await auditRefusal(msg);
    return msg;
  }

  // 2. Host key pinning per owner + host + port (#815).
  const hostKeyStore = resolveHostKeyStore(options);
  const runSsh = options.runSsh ?? defaultRunSsh;
  const scanHostKey = options.scanHostKey ?? defaultScanHostKey;

  /*
   * A RESET REPLACES THE OLD KEY, IT DOES NOT FORGET IT FIRST. Deleting before the new key was read
   * left the host with no key when the read failed, and the next command would then trust any.
   */
  const pinned = resetHostKey
    ? null
    : await hostKeyStore.getSshHostKey(options.ownerUserId, host, port);

  let observedKey: SshHostKeyRecord | null = null;
  if (options.scanHostKey || !options.runSsh) {
    try {
      observedKey = await scanHostKey({ host, resolvedIp, port });
    } catch (error) {
      const msg = `Refused. ${error instanceof Error ? error.message : String(error)}`;
      await auditRefusal(msg);
      return msg;
    }
    if (pinned && pinned.fingerprint !== observedKey.fingerprint) {
      const msg = `Refused. SSH host key for ${host}:${port} changed (expected ${pinned.fingerprint}, got ${observedKey.fingerprint}). If you intentionally rebuilt this server, re-run with resetHostKey: true and approve the reset.`;
      await auditRefusal(msg);
      return msg;
    }
    if (!pinned) {
      await hostKeyStore.saveSshHostKey({
        ownerUserId: options.ownerUserId,
        host,
        port,
        fingerprint: observedKey.fingerprint,
        knownHostLine: observedKey.knownHostLine,
      });
    }
  }

  // 3. Vault secret check.
  const secret = await options.secretStore.materialize({
    ownerUserId: options.ownerUserId,
    agentId: options.botId,
    name: secretName,
  });
  if (!secret) {
    const msg = `Refused. Vault secret "${secretName}" was not found. Ask the person to save their SSH private key in the Vault first.`;
    await auditRefusal(msg);
    return msg;
  }
  if (!looksLikePrivateKey(secret.value)) {
    const msg = `Refused. Vault secret "${secretName}" does not look like an SSH private key (PEM/OpenSSH format). Passwords are not supported.`;
    await auditRefusal(msg);
    return msg;
  }

  // 4. Mandatory audit BEFORE executing root/SSH action (#815). Never swallow errors!
  const auditBefore = await mustAudit(options.auditStore, {
    eventType: "configuration.changed",
    targetType: "account_server",
    targetId: host,
    actorUserId: options.ownerUserId,
    payload: {
      change: "server_ssh_attempt",
      host,
      resolvedIp,
      user,
      port,
      secretName,
      commandSha256,
      command: redactedCommand,
      hostKeyFingerprint:
        observedKey?.fingerprint ?? pinned?.fingerprint ?? null,
      resetHostKey: Boolean(resetHostKey),
      agent: options.botId,
    },
  });
  if (!auditBefore.ok) return auditBefore.error;

  // 5. Enforce per-owner concurrent running SSH job cap (#815) before launching.
  pruneExpiredJobs();
  const maxConcurrent =
    options.maxConcurrentJobs ?? SSH_MAX_CONCURRENT_JOBS_PER_OWNER;
  let runningForOwner = 0;
  for (const existing of sshJobs.values()) {
    if (
      existing.ownerUserId === options.ownerUserId &&
      existing.status === "running"
    ) {
      runningForOwner += 1;
    }
  }
  if (runningForOwner >= maxConcurrent) {
    const msg = `Refused. Too many SSH commands are already running for your account (maximum ${maxConcurrent}). Wait for one to finish or cancel one with servers_status({ cancelJobId }).`;
    await auditRefusal(msg);
    return msg;
  }

  const jobId = `ssh_${randomUUID()}`;
  const controller = new AbortController();
  const job: SshBackgroundJob = {
    id: jobId,
    ownerUserId: options.ownerUserId,
    host,
    user,
    port,
    hostKeyFingerprint: observedKey?.fingerprint ?? pinned?.fingerprint ?? null,
    status: "running",
    startedAt: Date.now(),
    finishedAt: null,
    exitCode: null,
    stdout: "",
    stderr: "",
    controller,
  };
  sshJobs.set(jobId, job);

  const runPromise = (async (): Promise<{
    result: SshRunnerOutput;
    refusal?: string;
  }> => {
    const result = await runSsh({
      host,
      resolvedIp,
      port,
      user,
      privateKey: secret.value,
      command,
      timeoutMs: SSH_MAX_TIMEOUT_MS,
      pinnedKnownHostLine: pinned?.knownHostLine ?? observedKey?.knownHostLine,
      signal: controller.signal,
    });

    // If a custom runner returned a host key fingerprint without a separate scanner, pin/verify it here.
    if (result.hostKeyFingerprint) {
      if (pinned && pinned.fingerprint !== result.hostKeyFingerprint) {
        const msg = `Refused. SSH host key for ${host}:${port} changed (expected ${pinned.fingerprint}, got ${result.hostKeyFingerprint}). If you intentionally rebuilt this server, re-run with resetHostKey: true and approve the reset.`;
        job.status = "failed";
        job.finishedAt = Date.now();
        job.exitCode = 1;
        job.stderr = msg;
        await auditRefusal(msg);
        return { result, refusal: msg };
      }
      if (!pinned && !observedKey) {
        await hostKeyStore.saveSshHostKey({
          ownerUserId: options.ownerUserId,
          host,
          port,
          fingerprint: result.hostKeyFingerprint,
          knownHostLine:
            result.knownHostLine ?? `${host.toLowerCase()} ssh-ed25519 pinned`,
        });
      }
      job.hostKeyFingerprint = result.hostKeyFingerprint;
    }

    let stdout = stripSecrets(result.stdout, secret.value);
    let stderr = stripSecrets(result.stderr, secret.value);
    if (options.redactText) {
      stdout = await options.redactText(stdout);
      stderr = await options.redactText(stderr);
    }

    job.stdout = truncateOutput(stdout);
    job.stderr = truncateOutput(stderr);
    job.exitCode = result.exitCode;
    job.finishedAt = Date.now();
    if (job.status !== "cancelled" && job.status !== "interrupted") {
      job.status = result.exitCode === 0 ? "done" : "failed";
    }

    await safeAudit(options.auditStore, {
      eventType: "configuration.changed",
      targetType: "account_server",
      targetId: host,
      actorUserId: options.ownerUserId,
      payload: {
        change:
          result.exitCode === 0 ? "server_ssh_command" : "server_ssh_failed",
        host,
        resolvedIp,
        user,
        port,
        secretName,
        commandSha256,
        command: redactedCommand,
        exitCode: result.exitCode,
        hostKeyFingerprint: job.hostKeyFingerprint,
        agent: options.botId,
      },
    });

    return { result: { ...result, stdout: job.stdout, stderr: job.stderr } };
  })();

  const inlineWaitMs = options.inlineWaitMs ?? SSH_INLINE_WAIT_MS;
  const race = await Promise.race([
    runPromise.then((outcome) => ({ done: true as const, outcome })),
    new Promise<{ done: false }>((resolve) =>
      setTimeout(() => resolve({ done: false }), inlineWaitMs),
    ),
  ]);

  if (!race.done) {
    // Keep running in background up to 15 min; agent polls via `servers_status({ jobId })`.
    void runPromise.catch(() => undefined);
    return JSON.stringify(
      {
        status: "running",
        jobId,
        host,
        user,
        port,
        hostKeyFingerprint: job.hostKeyFingerprint,
        note: "Command is still running in the background (up to 15 minutes). Check progress with servers_status({ jobId }) or cancel with servers_status({ cancelJobId }).",
      },
      null,
      2,
    );
  }

  if (race.outcome.refusal) {
    return race.outcome.refusal;
  }

  return JSON.stringify(
    {
      status: job.status,
      jobId,
      host,
      user,
      port,
      hostKeyFingerprint: job.hostKeyFingerprint,
      exitCode: race.outcome.result.exitCode,
      stdout: race.outcome.result.stdout,
      stderr: race.outcome.result.stderr,
    },
    null,
    2,
  );
}

/**
 * Explicit non-tool entrypoint for executing an ALREADY-APPROVED server action from
 * `executeMcpApproval` (#815). Agent tools (`servers_remove`, `servers_run_ssh`) NEVER execute
 * without an active `ApprovalGate`.
 */
export async function executeApprovedServerAction(
  action: { toolRef: string; args: unknown },
  options: ApprovedExecutionOptions,
): Promise<string> {
  if (action.toolRef === SERVERS_REMOVE_REF) {
    return runApprovedRemove(action.args, options);
  }
  if (action.toolRef === SERVERS_SSH_REF) {
    return runApprovedSsh(action.args, options);
  }
  return "Refused. Unknown server approval action.";
}

/**
 * Built-in agent tools for external Turno servers (#103, #815):
 * - `servers_guide`: reads the short bilingual external-server guide.
 * - `servers_create_command`: generates a one-time install command for this user's account.
 * - `servers_status`: lists the user's servers, checks an open install claim, or inspects/cancels a background SSH job.
 * - `servers_remove`: removes a server from the account (strictly requires `options.gate`).
 * - `servers_run_ssh`: runs a command on an external server using a Vault SSH key (strictly requires `options.gate`).
 */
export function serverTools(options: ServerToolsOptions): GrantedTool[] {
  const guideTool: GrantedTool = {
    name: "servers_guide",
    ref: "servers/servers_guide",
    description:
      "Read the short Turno guide on setting up and managing an external server (VPS), including minimum requirements, install command, SSH via Vault + approval, and troubleshooting.",
    parameters: guideParams,
    async execute(args) {
      const parsed = guideParams.safeParse(args ?? {});
      if (!parsed.success) {
        return readServerGuide({});
      }
      return readServerGuide({
        topic: parsed.data.topic,
        locale: parsed.data.locale,
      });
    },
  };

  const createCommandTool: GrantedTool = {
    name: "servers_create_command",
    ref: "servers/servers_create_command",
    description:
      "Generate a one-time install command to connect an external Linux server (Ubuntu 22.04/24.04) to this person's Turno account. Valid for 15 minutes.",
    parameters: createCommandParams,
    async execute(args) {
      if (!options.ownerUserId) {
        return "Refused. A signed-in user is required to create an install command.";
      }
      const parsed = createCommandParams.safeParse(args ?? {});
      const name = parsed.success ? parsed.data.name || undefined : undefined;
      try {
        const created = await options.store.createClaim(
          options.ownerUserId,
          { name },
          { origin: options.origin },
        );
        return JSON.stringify(
          {
            claim: created.claim,
            expiresAt: created.expiresAt,
            expiresInSeconds: created.expiresInSeconds,
            command: created.command,
            commandForAgent: created.commandForAgent,
          },
          null,
          2,
        );
      } catch (error) {
        if (error instanceof ClaimLimitError) {
          return error.message;
        }
        throw error;
      }
    },
  };

  const statusTool: GrantedTool = {
    name: "servers_status",
    ref: "servers/servers_status",
    description:
      "List the external servers connected to this person's Turno account, check a one-time install claim, or inspect/cancel a running SSH job by jobId/cancelJobId.",
    parameters: statusParams,
    async execute(args) {
      if (!options.ownerUserId) {
        return "Refused. A signed-in user is required to check servers.";
      }
      pruneExpiredJobs();
      const parsed = statusParams.safeParse(args ?? {});
      const claimCode = parsed.success ? (parsed.data.claim ?? "") : "";
      const jobId = parsed.success ? (parsed.data.jobId ?? "") : "";
      const cancelJobId = parsed.success ? (parsed.data.cancelJobId ?? "") : "";

      if (cancelJobId) {
        const job = sshJobs.get(cancelJobId);
        if (!job || job.ownerUserId !== options.ownerUserId) {
          return JSON.stringify({
            job: { id: cancelJobId, state: "not_found" },
          });
        }
        if (job.status === "running") {
          job.status = "cancelled";
          job.finishedAt = Date.now();
          job.controller.abort();
        }
        return JSON.stringify(
          {
            job: {
              id: job.id,
              status: job.status,
              host: job.host,
              user: job.user,
              port: job.port,
              exitCode: job.exitCode,
              stdout: job.stdout,
              stderr: job.stderr,
            },
          },
          null,
          2,
        );
      }

      if (jobId) {
        const job = sshJobs.get(jobId);
        if (!job || job.ownerUserId !== options.ownerUserId) {
          return JSON.stringify({ job: { id: jobId, state: "not_found" } });
        }
        return JSON.stringify(
          {
            job: {
              id: job.id,
              status: job.status,
              host: job.host,
              user: job.user,
              port: job.port,
              hostKeyFingerprint: job.hostKeyFingerprint,
              exitCode: job.exitCode,
              stdout: job.stdout,
              stderr: job.stderr,
            },
          },
          null,
          2,
        );
      }

      const servers = await options.store.list(options.ownerUserId);
      const claim = claimCode
        ? await options.store.claimState(options.ownerUserId, claimCode)
        : null;

      const payload: Record<string, unknown> = {
        servers,
        ...(claimCode ? { claim: claim ?? { state: "not_found" } } : {}),
      };

      if (servers.length === 0) {
        payload.note =
          "No external servers connected yet. By default Turno runs on your own computer; if you prefer a managed server without running a VPS, Turno Cloud is also available at /servers.";
      }

      return JSON.stringify(payload, null, 2);
    },
  };

  const removeTool: GrantedTool = {
    name: "servers_remove",
    ref: SERVERS_REMOVE_REF,
    description:
      "Remove an external server from this person's Turno account and revoke its server token. Always requires explicit user approval.",
    parameters: removeParams,
    async execute(args) {
      if (!options.ownerUserId) {
        return "Refused. A signed-in user is required to remove a server.";
      }
      if (!options.gate) {
        return "Refused. Explicit user approval is required to remove a server.";
      }
      const parsed = removeParams.safeParse(args);
      if (!parsed.success) {
        return "Refused. A serverId is required.";
      }
      const { serverId } = parsed.data;
      const context = currentApprovalContext();
      if (!context) {
        return "Refused. A signed conversation is required to request approval.";
      }
      const servers = await options.store.list(options.ownerUserId);
      const targetServer = servers.find((server) => server.id === serverId);
      const targetLabel = targetServer
        ? `${targetServer.name} (${targetServer.address})`
        : serverId;

      const removeArgs = targetServer
        ? {
            serverId,
            serverName: targetServer.name,
            address: targetServer.address,
          }
        : { serverId };

      const permit = await options.gate({
        actorId: options.ownerUserId,
        botId: options.botId,
        toolRef: SERVERS_REMOVE_REF,
        effect: "delete",
        scope: "servers",
        args: removeArgs,
        target: `Remove server ${targetLabel}`,
        requiresApproval: true,
        origin: "mcp",
        continuation: context,
      });
      if (permit && "replay" in permit) {
        return typeof permit.replay === "string"
          ? permit.replay
          : JSON.stringify(permit.replay);
      }
      const answer = await runApprovedRemove({ serverId }, options);
      await permit?.complete(answer);
      return answer;
    },
  };

  const sshTool: GrantedTool = {
    name: "servers_run_ssh",
    ref: SERVERS_SSH_REF,
    description:
      "Run a command on an external server over SSH using a private key stored in the user's Vault (never plaintext keys or passwords). Always requires explicit user approval.",
    parameters: sshParams,
    async execute(args) {
      if (!options.ownerUserId) {
        return "Refused. A signed-in user is required to run SSH commands.";
      }
      if (!options.gate) {
        return "Refused. Explicit user approval is required to run SSH commands.";
      }
      const rawObj =
        args && typeof args === "object"
          ? (args as Record<string, unknown>)
          : {};
      if ("password" in rawObj || "privateKey" in rawObj || "key" in rawObj) {
        return "Refused. Plaintext SSH passwords or private keys are never accepted. Store the SSH key in the Vault and pass secretName instead.";
      }
      const parsed = sshParams.safeParse(args);
      if (!parsed.success) {
        return "Refused. Invalid SSH parameters (host, user, secretName, and command are required).";
      }
      const rawHost = parsed.data.host;
      const { user, secretName, command, resetHostKey } = parsed.data;
      const port = parsed.data.port ?? 22;

      if (!SSH_HOST_RE.test(rawHost) || rawHost.startsWith("-")) {
        return "Refused. Invalid SSH host.";
      }
      const host = normalizeSshHost(rawHost);
      if (!host || host.startsWith("-")) {
        return "Refused. Invalid SSH host.";
      }
      if (!SSH_USER_RE.test(user)) {
        return "Refused. Invalid SSH username.";
      }
      if (!SECRET_NAME.test(secretName)) {
        return "Refused. secretName must be a valid Vault secret name (e.g. VPS_SSH_KEY).";
      }
      if (!options.secretStore) {
        return "Refused. The Vault secret store is not available on this server.";
      }

      const context = currentApprovalContext();
      if (!context) {
        return "Refused. A signed conversation is required to request approval.";
      }

      // Refuse commands that cannot be displayed in full on the approval card instead of truncating (#815).
      const formattedCommand = formatCommandForApproval(command);
      const resetPrefix = resetHostKey ? "[RESET HOST KEY] " : "";
      const target = `${resetPrefix}ssh ${user}@${host}:${port} — ${formattedCommand}`;
      if (
        command.length > SSH_MAX_COMMAND_CHARS ||
        formattedCommand.length > SSH_APPROVAL_PREVIEW_CEILING ||
        target.length > SSH_APPROVAL_PREVIEW_CEILING
      ) {
        return `Refused. Command exceeds the approval card display limit (${SSH_MAX_COMMAND_CHARS} characters) and cannot be shown in full. Shorten the command or run a script file instead.`;
      }

      const safeArgs = {
        host,
        user,
        port,
        secretName,
        command,
        ...(resetHostKey ? { resetHostKey: true } : {}),
      };

      const permit = await options.gate({
        actorId: options.ownerUserId,
        botId: options.botId,
        toolRef: SERVERS_SSH_REF,
        effect: "write",
        scope: "servers",
        args: safeArgs,
        target,
        requiresApproval: true,
        origin: "mcp",
        continuation: context,
      });
      if (permit && "replay" in permit) {
        return typeof permit.replay === "string"
          ? permit.replay
          : JSON.stringify(permit.replay);
      }
      const answer = await runApprovedSsh(safeArgs, options);
      await permit?.complete(answer);
      return answer;
    },
  };

  return [guideTool, createCommandTool, statusTool, removeTool, sshTool];
}
