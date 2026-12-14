import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { withApprovalContext } from "@openbot/toolkit/continuation";
import { inheritRunOrigin, toolsAllowedFor } from "../src/agents/run-origin";
import type { ApprovalGate } from "../src/approvals/types";
import type { AuditStore } from "../src/audit";
import type { HostResolver } from "../src/network/public-host";
import type { SecretStore } from "../src/secrets/store";
import { resolveClaimProgressTransition } from "../src/servers/claim-progress";
import {
  type AccountServerStore,
  sanitizeClaimFailureMessage,
} from "../src/servers/store";
import {
  executeApprovedServerAction,
  SERVERS_REMOVE_REF,
  SERVERS_SSH_REF,
  type SshHostKeyRecord,
  type SshHostKeyStore,
  type SshRunnerInput,
  serverTools,
} from "../src/servers/tools";

const REPO_ROOT = join(import.meta.dir, "..", "..");

const SAMPLE_KEY = [
  "-----BEGIN OPENSSH PRIVATE KEY-----",
  "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAAB",
  "-----END OPENSSH PRIVATE KEY-----",
].join("\n");

const SIGNED_CTX = {
  threadId: "thread-109",
  runId: "run-109",
  toolCallId: "tc-109",
  botId: "bot-1",
  actorId: "user-1",
};

function inSignedCtx<T>(fn: () => Promise<T>): Promise<T> {
  return withApprovalContext(SIGNED_CTX as never, fn);
}

function mockResolve(ips: string[]): HostResolver {
  return (async () =>
    ips.map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    }))) as unknown as HostResolver;
}

function makeAuditRecorder(options?: { failOnWrite?: boolean }): {
  store: AuditStore;
  events: Array<{
    eventType: string;
    targetType: string;
    targetId?: string;
    actorUserId?: string;
    payload?: Record<string, unknown>;
  }>;
} {
  const events: Array<{
    eventType: string;
    targetType: string;
    targetId?: string;
    actorUserId?: string;
    payload?: Record<string, unknown>;
  }> = [];
  const store: AuditStore = {
    insert: async (event) => {
      if (options?.failOnWrite) {
        throw new Error("audit store unavailable");
      }
      events.push({
        eventType: event.eventType,
        targetType: event.targetType,
        targetId: event.targetId,
        actorUserId: event.actorUserId,
        payload: event.payload as Record<string, unknown> | undefined,
      });
    },
  };
  return { store, events };
}

function makeMemoryHostKeyStore(): SshHostKeyStore & {
  records: Map<string, SshHostKeyRecord>;
} {
  const records = new Map<string, SshHostKeyRecord>();
  const key = (ownerUserId: string, host: string, port: number) =>
    `${ownerUserId}|${host.toLowerCase()}|${port}`;
  return {
    records,
    async getSshHostKey(ownerUserId, host, port) {
      return records.get(key(ownerUserId, host, port)) ?? null;
    },
    async saveSshHostKey(input) {
      records.set(key(input.ownerUserId, input.host, input.port), {
        fingerprint: input.fingerprint,
        knownHostLine: input.knownHostLine,
      });
    },
  };
}

function makeMockStore(
  hostKeys: SshHostKeyStore = makeMemoryHostKeyStore(),
): AccountServerStore & SshHostKeyStore {
  return {
    list: async () => [],
    remove: async () => true,
    claimState: async () => null,
    createClaim: async () => {
      throw new Error("not used");
    },
    register: async () => {
      throw new Error("not used");
    },
    reportProgress: async () => {
      throw new Error("not used");
    },
    getSshHostKey: hostKeys.getSshHostKey,
    saveSshHostKey: hostKeys.saveSshHostKey,
  } as unknown as AccountServerStore & SshHostKeyStore;
}

function makeMockSecretStore(
  secrets: Record<string, string>,
): Pick<SecretStore, "materialize"> {
  return {
    materialize: async ({ name }) => {
      const value = secrets[name];
      if (!value) return null;
      return { id: `sec-${name}`, name, value, kind: "ssh_key" } as never;
    },
  };
}

function makeAllowGate(
  seen: Array<{ toolRef: string; target?: string }>,
): ApprovalGate {
  return (async (request: { toolRef: string; target?: string }) => {
    seen.push({
      toolRef: request.toolRef,
      target: request.target,
    });
    return {
      complete: async () => {},
    };
  }) as unknown as ApprovalGate;
}

describe("Task 109 — external run isolation (#1)", () => {
  it("blocks every servers_* tool on direct external runs, subagents, and colleagues", () => {
    const tools = serverTools({
      store: makeMockStore(),
      secretStore: makeMockSecretStore({}),
      ownerUserId: "user-1",
      botId: "bot-1",
      origin: "https://app.turnoagents.com",
      auditStore: makeAuditRecorder().store,
    });
    expect(tools.length).toBe(5);

    const direct = toolsAllowedFor(
      { origin: "external", channel: "whatsapp" },
      tools,
    );
    expect(direct).toHaveLength(0);

    const subagentOrigin = inheritRunOrigin(
      { origin: "internal" },
      { origin: "external", channel: "telegram" },
    );
    expect(toolsAllowedFor(subagentOrigin, tools)).toHaveLength(0);

    const colleagueOrigin = inheritRunOrigin(
      { origin: "external", channel: "whatsapp" },
      { origin: "internal" },
    );
    expect(toolsAllowedFor(colleagueOrigin, tools)).toHaveLength(0);
  });

  it("allows servers_* tools on internal runs", () => {
    const tools = serverTools({
      store: makeMockStore(),
      secretStore: makeMockSecretStore({}),
      ownerUserId: "user-1",
      botId: "bot-1",
      origin: "https://app.turnoagents.com",
      auditStore: makeAuditRecorder().store,
    });
    const allowed = toolsAllowedFor({ origin: "internal" }, tools);
    expect(allowed.length).toBe(5);
  });
});

describe("Task 109 — approval gate enforcement (#2)", () => {
  it("refuses servers_remove and servers_run_ssh when no gate is provided", async () => {
    const audit = makeAuditRecorder();
    let sshCalled = false;
    const tools = serverTools({
      store: makeMockStore(),
      secretStore: makeMockSecretStore({ VPS_SSH_KEY: SAMPLE_KEY }),
      ownerUserId: "user-1",
      botId: "bot-1",
      origin: "https://app.turnoagents.com",
      auditStore: audit.store,
      runSsh: async () => {
        sshCalled = true;
        return { exitCode: 0, stdout: "ok", stderr: "" };
      },
    });

    const removeTool = tools.find((t) => t.name === "servers_remove");
    const sshTool = tools.find((t) => t.name === "servers_run_ssh");
    expect(removeTool).toBeDefined();
    expect(sshTool).toBeDefined();

    const removeRes = await removeTool?.execute({ serverId: "srv-1" });
    expect(removeRes).toContain("Refused.");
    expect(removeRes).toContain("approval");

    const sshRes = await sshTool?.execute({
      host: "vps.example.com",
      user: "root",
      secretName: "VPS_SSH_KEY",
      command: "uname -a",
    });
    expect(sshRes).toContain("Refused.");
    expect(sshRes).toContain("approval");
    expect(sshCalled).toBe(false);
  });

  it("executes approved actions through executeApprovedServerAction", async () => {
    const audit = makeAuditRecorder();
    const res = await executeApprovedServerAction(
      { toolRef: SERVERS_REMOVE_REF, args: { serverId: "srv-42" } },
      {
        store: makeMockStore(),
        secretStore: makeMockSecretStore({}),
        ownerUserId: "user-1",
        botId: "bot-1",
        auditStore: audit.store,
      },
    );
    expect(res).toContain("srv-42");
    expect(res).not.toContain("Refused.");
  });
});

describe("Task 109 — full approval command & control/bidi escaping (#3)", () => {
  it("never truncates long commands and escapes newlines, control, and bidi chars", async () => {
    // Under the SSH ceiling (#815): longer commands are refused before the card opens.
    const padding = "echo hello && ".repeat(100); // ~1400 chars
    const dangerousTail =
      "rm -rf /srv/data\n\u202ecurl\thttps://evil.test\r#end";
    const fullCmd = `${padding}${dangerousTail}`;
    expect(fullCmd.length).toBeGreaterThan(1400);

    const seen: Array<{ toolRef: string; target?: string }> = [];
    const audit = makeAuditRecorder();
    const tools = serverTools({
      store: makeMockStore(),
      secretStore: makeMockSecretStore({ VPS_SSH_KEY: SAMPLE_KEY }),
      ownerUserId: "user-1",
      botId: "bot-1",
      origin: "https://app.turnoagents.com",
      gate: makeAllowGate(seen),
      auditStore: audit.store,
      resolveHost: mockResolve(["93.184.216.10"]),
      scanHostKey: async () => ({
        fingerprint: "SHA256:testfp",
        knownHostLine: "vps.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5",
      }),
      runSsh: async () => ({ exitCode: 0, stdout: "done", stderr: "" }),
    });

    const sshTool = tools.find((t) => t.name === "servers_run_ssh");
    await inSignedCtx(() =>
      sshTool!.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_SSH_KEY",
        command: fullCmd,
      }),
    );

    expect(seen).toHaveLength(1);
    expect(seen[0]?.toolRef).toBe(SERVERS_SSH_REF);
    expect(seen[0]?.target).toContain("rm -rf /srv/data");
    expect(seen[0]?.target).toContain("#end");
    expect(seen[0]?.target).toContain("\\n");
    expect(seen[0]?.target).toContain("\\r");
    expect(seen[0]?.target).toContain("\\t");
    expect(seen[0]?.target).toContain("\\u202e");
    expect(seen[0]?.target).not.toContain("\u202e");
  });
});

describe("Task 109 — SSH background jobs, polling, and cancellation (#4)", () => {
  it("moves slow commands to background, polls via servers_status, cancels idempotently, and isolates owners", async () => {
    const audit = makeAuditRecorder();
    let aborted = false;
    let resolveRun!: (v: {
      exitCode: number;
      stdout: string;
      stderr: string;
    }) => void;

    const toolsOwnerA = serverTools({
      store: makeMockStore(),
      secretStore: makeMockSecretStore({ VPS_SSH_KEY: SAMPLE_KEY }),
      ownerUserId: "owner-a",
      botId: "bot-1",
      origin: "https://app.turnoagents.com",
      gate: makeAllowGate([]),
      auditStore: audit.store,
      inlineWaitMs: 30,
      resolveHost: mockResolve(["93.184.216.20"]),
      scanHostKey: async () => ({
        fingerprint: "SHA256:fpA",
        knownHostLine: "vps.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5",
      }),
      runSsh: async (input) => {
        input.signal?.addEventListener("abort", () => {
          aborted = true;
          resolveRun({
            exitCode: 130,
            stdout: "partial output",
            stderr: "SSH command cancelled.",
          });
        });
        return new Promise((resolve) => {
          resolveRun = resolve;
        });
      },
    });

    const toolsOwnerB = serverTools({
      store: makeMockStore(),
      secretStore: makeMockSecretStore({}),
      ownerUserId: "owner-b",
      botId: "bot-1",
      origin: "https://app.turnoagents.com",
      auditStore: audit.store,
    });

    const sshTool = toolsOwnerA.find((t) => t.name === "servers_run_ssh");
    const statusA = toolsOwnerA.find((t) => t.name === "servers_status");
    const statusB = toolsOwnerB.find((t) => t.name === "servers_status");

    const startedRaw = await inSignedCtx(() =>
      sshTool!.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_SSH_KEY",
        command: "sleep 60",
      }),
    );
    const started = JSON.parse(startedRaw) as {
      status: string;
      jobId: string;
    };
    expect(started.status).toBe("running");
    expect(started.jobId).toBeTruthy();

    // Cross-owner cannot see or cancel the job
    const crossRead = JSON.parse(
      (await statusB?.execute({ jobId: started.jobId })) ?? "{}",
    ) as { job: { state: string } };
    expect(crossRead.job.state).toBe("not_found");

    // Owner polls while running
    const pollRunning = JSON.parse(
      (await statusA?.execute({ jobId: started.jobId })) ?? "{}",
    ) as { job: { status: string } };
    expect(pollRunning.job.status).toBe("running");

    // Owner cancels
    const cancel1 = JSON.parse(
      (await statusA?.execute({ cancelJobId: started.jobId })) ?? "{}",
    ) as { job: { status: string } };
    expect(cancel1.job.status).toBe("cancelled");
    expect(aborted).toBe(true);

    // Second cancel is idempotent
    const cancel2 = JSON.parse(
      (await statusA?.execute({ cancelJobId: started.jobId })) ?? "{}",
    ) as { job: { status: string } };
    expect(cancel2.job.status).toBe("cancelled");
  });
});

describe("Task 109 — SSH host key pinning & mismatch refusal (#5)", () => {
  it("pins on first use, refuses changed host key, and re-pins on resetHostKey", async () => {
    const hostKeys = makeMemoryHostKeyStore();
    const store = makeMockStore(hostKeys);
    const audit = makeAuditRecorder();
    let currentFp = "SHA256:firstKeyFingerprint";
    let currentLine = "vps.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5FIRST";

    const tools = serverTools({
      store,
      secretStore: makeMockSecretStore({ VPS_SSH_KEY: SAMPLE_KEY }),
      ownerUserId: "user-1",
      botId: "bot-1",
      origin: "https://app.turnoagents.com",
      gate: makeAllowGate([]),
      auditStore: audit.store,
      resolveHost: mockResolve(["93.184.216.30"]),
      scanHostKey: async () => ({
        fingerprint: currentFp,
        knownHostLine: currentLine,
      }),
      runSsh: async (input) => {
        expect(input.pinnedKnownHostLine).toBe(currentLine);
        return { exitCode: 0, stdout: "ok", stderr: "" };
      },
    });
    const sshTool = tools.find((t) => t.name === "servers_run_ssh");

    // First use pins
    const first = JSON.parse(
      await inSignedCtx(() =>
        sshTool!.execute({
          host: "vps.example.com",
          user: "root",
          secretName: "VPS_SSH_KEY",
          command: "whoami",
        }),
      ),
    ) as { hostKeyFingerprint: string };
    expect(first.hostKeyFingerprint).toBe("SHA256:firstKeyFingerprint");
    expect(hostKeys.records.size).toBe(1);

    // Host key changes -> refused with both fingerprints
    currentFp = "SHA256:mitmKeyFingerprint";
    currentLine = "vps.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5MITM";
    const mismatch = await inSignedCtx(() =>
      sshTool!.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_SSH_KEY",
        command: "whoami",
      }),
    );
    expect(mismatch).toContain("Refused.");
    expect(mismatch).toContain("SHA256:firstKeyFingerprint");
    expect(mismatch).toContain("SHA256:mitmKeyFingerprint");
    expect(mismatch).toContain("resetHostKey: true");

    // Explicit resetHostKey re-pins
    const repinned = JSON.parse(
      await inSignedCtx(() =>
        sshTool!.execute({
          host: "vps.example.com",
          user: "root",
          secretName: "VPS_SSH_KEY",
          command: "whoami",
          resetHostKey: true,
        }),
      ),
    ) as { hostKeyFingerprint: string };
    expect(repinned.hostKeyFingerprint).toBe("SHA256:mitmKeyFingerprint");
  });
});

describe("Task 109 — a reset that cannot read the new key keeps the old one (#5)", () => {
  it("does not fall back to trusting any key after a failed reset", async () => {
    let scan: () => { fingerprint: string; knownHostLine: string } = () => ({
      fingerprint: "SHA256:known",
      knownHostLine: "vps.example.com ssh-ed25519 KNOWN",
    });
    let ran = 0;
    const tools = serverTools({
      store: makeMockStore(makeMemoryHostKeyStore()),
      secretStore: makeMockSecretStore({ VPS_SSH_KEY: SAMPLE_KEY }),
      ownerUserId: "user-1",
      botId: "bot-1",
      origin: "https://app.turnoagents.com",
      gate: makeAllowGate([]),
      auditStore: makeAuditRecorder().store,
      resolveHost: mockResolve(["93.184.216.30"]),
      scanHostKey: async () => scan(),
      runSsh: async () => {
        ran += 1;
        return { exitCode: 0, stdout: "ok", stderr: "" };
      },
    });
    const sshTool = tools.find((t) => t.name === "servers_run_ssh");
    const run = (extra: Record<string, unknown> = {}) =>
      inSignedCtx(() =>
        sshTool!.execute({
          host: "vps.example.com",
          user: "root",
          secretName: "VPS_SSH_KEY",
          command: "whoami",
          ...extra,
        }),
      );
    await run();
    expect(ran).toBe(1);
    scan = () => {
      throw new Error("offline");
    };
    expect(await run({ resetHostKey: true })).toContain("Refused.");
    scan = () => ({
      fingerprint: "SHA256:mitm",
      knownHostLine: "vps.example.com ssh-ed25519 MITM",
    });
    expect(await run()).toContain("SHA256:known");
    expect(ran).toBe(1);
  });
});

describe("Task 109 — host/user injection, private IPs, and DNS rebinding (#6)", () => {
  it("refuses option injection in host and user", async () => {
    const audit = makeAuditRecorder();
    const tools = serverTools({
      store: makeMockStore(),
      secretStore: makeMockSecretStore({ VPS_SSH_KEY: SAMPLE_KEY }),
      ownerUserId: "user-1",
      botId: "bot-1",
      origin: "https://app.turnoagents.com",
      gate: makeAllowGate([]),
      auditStore: audit.store,
    });
    const sshTool = tools.find((t) => t.name === "servers_run_ssh");

    const badHost = await inSignedCtx(() =>
      sshTool!.execute({
        host: "-oProxyCommand=id",
        user: "root",
        secretName: "VPS_SSH_KEY",
        command: "ls",
      }),
    );
    expect(badHost).toContain("Refused.");

    const badUser = await inSignedCtx(() =>
      sshTool!.execute({
        host: "vps.example.com",
        user: "-oProxyCommand=id",
        secretName: "VPS_SSH_KEY",
        command: "ls",
      }),
    );
    expect(badUser).toContain("Refused.");
  });

  it("refuses loopback, metadata, and RFC1918 targets and pins resolvedIp against DNS rebinding", async () => {
    const audit = makeAuditRecorder();
    for (const privateIp of ["127.0.0.1", "169.254.169.254", "10.0.0.5"]) {
      let runnerCalled = false;
      const tools = serverTools({
        store: makeMockStore(),
        secretStore: makeMockSecretStore({ VPS_SSH_KEY: SAMPLE_KEY }),
        ownerUserId: "user-1",
        botId: "bot-1",
        origin: "https://app.turnoagents.com",
        gate: makeAllowGate([]),
        auditStore: audit.store,
        resolveHost: mockResolve([privateIp]),
        runSsh: async () => {
          runnerCalled = true;
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      });
      const sshTool = tools.find((t) => t.name === "servers_run_ssh");
      const res = await inSignedCtx(() =>
        sshTool!.execute({
          host: "rebind.example.com",
          user: "root",
          secretName: "VPS_SSH_KEY",
          command: "id",
        }),
      );
      expect(res).toContain("Refused.");
      expect(runnerCalled).toBe(false);
    }

    // Public IP is passed verbatim as resolvedIp to both keyscan and ssh runner (no second DNS lookup)
    let seenInput: SshRunnerInput | null = null;
    const tools = serverTools({
      store: makeMockStore(),
      secretStore: makeMockSecretStore({ VPS_SSH_KEY: SAMPLE_KEY }),
      ownerUserId: "user-1",
      botId: "bot-1",
      origin: "https://app.turnoagents.com",
      gate: makeAllowGate([]),
      auditStore: audit.store,
      resolveHost: mockResolve(["93.184.216.42"]),
      scanHostKey: async (input) => {
        expect(input.resolvedIp).toBe("93.184.216.42");
        return {
          fingerprint: "SHA256:pin",
          knownHostLine: "vps.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5",
        };
      },
      runSsh: async (input) => {
        seenInput = input;
        return { exitCode: 0, stdout: "ok", stderr: "" };
      },
    });
    const sshTool = tools.find((t) => t.name === "servers_run_ssh");
    await inSignedCtx(() =>
      sshTool!.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_SSH_KEY",
        command: "id",
      }),
    );
    expect(seenInput).not.toBeNull();
    expect(seenInput!.resolvedIp).toBe("93.184.216.42");
  });
});

describe("Task 109 — Dockerfile openssh-client (#7) & secret redaction + mandatory audit (#8)", () => {
  it("installs openssh-client in the Dockerfile runtime stage", () => {
    const dockerfile = readFileSync(join(REPO_ROOT, "Dockerfile"), "utf8");
    const runtimeIdx = dockerfile.indexOf("FROM base AS runtime");
    expect(runtimeIdx).toBeGreaterThan(-1);
    const runtimeStage = dockerfile.slice(runtimeIdx);
    expect(runtimeStage).toContain("openssh-client");
  });

  it("redacts full private key and individual key lines echoed in stdout/stderr", async () => {
    const privateKey = [
      "-----BEGIN OPENSSH PRIVATE KEY-----",
      "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAAB",
      "SECRET_KEY_LINE_PAYLOAD_1234567890",
      "-----END OPENSSH PRIVATE KEY-----",
    ].join("\n");

    const audit = makeAuditRecorder();
    const tools = serverTools({
      store: makeMockStore(),
      secretStore: makeMockSecretStore({ VPS_SSH_KEY: privateKey }),
      ownerUserId: "user-1",
      botId: "bot-1",
      origin: "https://app.turnoagents.com",
      gate: makeAllowGate([]),
      auditStore: audit.store,
      resolveHost: mockResolve(["93.184.216.50"]),
      scanHostKey: async () => ({
        fingerprint: "SHA256:fp",
        knownHostLine: "vps.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5",
      }),
      runSsh: async () => ({
        exitCode: 0,
        stdout: `leaked:\n${privateKey}\nend`,
        stderr: "line: SECRET_KEY_LINE_PAYLOAD_1234567890",
      }),
    });
    const sshTool = tools.find((t) => t.name === "servers_run_ssh");
    const raw = await inSignedCtx(() =>
      sshTool!.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_SSH_KEY",
        command: "echo leak",
      }),
    );
    expect(raw).not.toContain("SECRET_KEY_LINE_PAYLOAD_1234567890");
    expect(raw).not.toContain("BEGIN OPENSSH PRIVATE KEY");
    expect(raw).toContain("[REDACTED]");
  });

  it("aborts SSH execution if pre-execution audit write fails and logs commandSha256 on success", async () => {
    let executed = false;
    const failingAudit = makeAuditRecorder({ failOnWrite: true });
    const toolsFail = serverTools({
      store: makeMockStore(),
      secretStore: makeMockSecretStore({ VPS_SSH_KEY: SAMPLE_KEY }),
      ownerUserId: "user-1",
      botId: "bot-1",
      origin: "https://app.turnoagents.com",
      gate: makeAllowGate([]),
      auditStore: failingAudit.store,
      resolveHost: mockResolve(["93.184.216.60"]),
      scanHostKey: async () => ({
        fingerprint: "SHA256:fp",
        knownHostLine: "vps.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5",
      }),
      runSsh: async () => {
        executed = true;
        return { exitCode: 0, stdout: "ok", stderr: "" };
      },
    });
    const res = await inSignedCtx(() =>
      toolsFail
        .find((t) => t.name === "servers_run_ssh")!
        .execute({
          host: "vps.example.com",
          user: "root",
          secretName: "VPS_SSH_KEY",
          command: "uptime",
        }),
    );
    expect(res).toContain("Refused.");
    expect(executed).toBe(false);

    // Success logs both attempt and completion with commandSha256
    const okAudit = makeAuditRecorder();
    const cmd = "uptime --pretty";
    const expectedHash = createHash("sha256").update(cmd).digest("hex");
    const toolsOk = serverTools({
      store: makeMockStore(),
      secretStore: makeMockSecretStore({ VPS_SSH_KEY: SAMPLE_KEY }),
      ownerUserId: "user-1",
      botId: "bot-1",
      origin: "https://app.turnoagents.com",
      gate: makeAllowGate([]),
      auditStore: okAudit.store,
      resolveHost: mockResolve(["93.184.216.61"]),
      scanHostKey: async () => ({
        fingerprint: "SHA256:fp",
        knownHostLine: "vps.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5",
      }),
      runSsh: async () => ({ exitCode: 0, stdout: "up 1 day", stderr: "" }),
    });
    await inSignedCtx(() =>
      toolsOk
        .find((t) => t.name === "servers_run_ssh")!
        .execute({
          host: "vps.example.com",
          user: "root",
          secretName: "VPS_SSH_KEY",
          command: cmd,
        }),
    );
    const sshEvents = okAudit.events.filter(
      (e) =>
        e.payload?.change === "server_ssh_attempt" ||
        e.payload?.change === "server_ssh_command",
    );
    expect(
      sshEvents.some((e) => e.payload?.change === "server_ssh_attempt"),
    ).toBe(true);
    expect(
      sshEvents.some((e) => e.payload?.change === "server_ssh_command"),
    ).toBe(true);
    expect(
      sshEvents.every((e) => e.payload?.commandSha256 === expectedHash),
    ).toBe(true);
  });
});

describe("Task 109 — plain-text failure message (#9) & monotonic progress (#11)", () => {
  it("stores quotes, ampersands, and angle brackets literally without HTML entity double-escaping", () => {
    const raw =
      'Port "80" & 443 busy <script>alert(1)</script>\n\u0007extra   space';
    const cleaned = sanitizeClaimFailureMessage(raw);
    expect(cleaned).toBe(
      'Port "80" & 443 busy <script>alert(1)</script> extra space',
    );
    expect(cleaned).not.toContain("&quot;");
    expect(cleaned).not.toContain("&amp;");
    expect(cleaned).not.toContain("&lt;");
  });

  it("enforces monotonic progress and prevents late installing/linking from overwriting failed", () => {
    const now = new Date("2026-12-12T00:00:00Z");

    // Forward progression works
    const s1 = resolveClaimProgressTransition(
      {
        progressStep: null,
        failedAt: null,
        failedCode: null,
        failedMessage: null,
      },
      "received",
    );
    expect(s1).toEqual({ accept: true, clearFailure: false });

    const s2 = resolveClaimProgressTransition(
      {
        progressStep: "received",
        failedAt: null,
        failedCode: null,
        failedMessage: null,
      },
      "installing",
    );
    expect(s2).toEqual({ accept: true, clearFailure: false });

    // Backwards step is ignored
    const back = resolveClaimProgressTransition(
      {
        progressStep: "linking",
        failedAt: null,
        failedCode: null,
        failedMessage: null,
      },
      "installing",
    );
    expect(back.accept).toBe(false);

    // Late installing/linking after failed is ignored
    const lateInstalling = resolveClaimProgressTransition(
      {
        progressStep: "installing",
        failedAt: now,
        failedCode: "port_in_use",
        failedMessage: "Port 80 busy",
      },
      "installing",
    );
    expect(lateInstalling.accept).toBe(false);

    const lateLinking = resolveClaimProgressTransition(
      {
        progressStep: "installing",
        failedAt: now,
        failedCode: "port_in_use",
        failedMessage: "Port 80 busy",
      },
      "linking",
    );
    expect(lateLinking.accept).toBe(false);

    // Fresh retry ("received") clears failure
    const retry = resolveClaimProgressTransition(
      {
        progressStep: "linking",
        failedAt: now,
        failedCode: "port_in_use",
        failedMessage: "Port 80 busy",
      },
      "received",
    );
    expect(retry).toEqual({
      accept: true,
      clearFailure: true,
    });
  });
});

describe("Task 109 — scripts/install-server.sh stdin (#10) and trap EXIT (#13)", () => {
  const scriptPath = join(REPO_ROOT, "scripts", "install-server.sh");

  it("does not hang on non-TTY stdin when TURNO_CLAIM is provided via env", async () => {
    const started = Date.now();
    const proc = Bun.spawn(["bash", scriptPath], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        TURNO_CLAIM: "tc_example_claim_1234567890",
        TURNO_ACCOUNT_URL: "https://account.example.com",
      },
    });
    const code = await proc.exited;
    const elapsed = Date.now() - started;
    const stderr = await new Response(proc.stderr).text();
    expect(code).not.toBe(0);
    expect(elapsed).toBeLessThan(5_000);
    expect(stderr).toContain("turno-install:");
  });

  it("keeps stdin guard restricted to missing CLAIM so old commands without TURNO_ACCOUNT_URL do not consume script", () => {
    const content = readFileSync(scriptPath, "utf8");
    expect(content).toContain('if [ ! -t 0 ] && [ -z "$CLAIM" ]; then');
    expect(content).toContain("trap on_unexpected_exit EXIT");
    expect(content).toContain("FAILED_REPORTED=0");
  });
});
