/**
 * SENTINEL-815 — adversarial round on the external server tools (#103 + #109).
 *
 * The proof tests are written as the SECURE expectation. A red test is a finding: it shows the
 * product does what the report says it should not. The green ones are the attacks that held.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { withApprovalContext } from "@openbot/toolkit/continuation";
import { approvalDetails } from "../../shared/tool-name";
import { type RunOrigin, toolsAllowedFor } from "../src/agents/run-origin";
import type { ApprovalGate } from "../src/approvals/types";
import { approvalPreview } from "../src/approvals/types";
import type { AuditStore } from "../src/audit";
import type { HostResolver } from "../src/network/public-host";
import type { SecretStore } from "../src/secrets/store";
import {
  type AccountServerStore,
  sanitizeClaimFailureMessage,
} from "../src/servers/store";
import {
  executeApprovedServerAction,
  SERVERS_SSH_REF,
  type SshHostKeyRecord,
  type SshHostKeyStore,
  type SshRunnerInput,
  type SshRunnerOutput,
  serverTools,
} from "../src/servers/tools";

const OWNER = "user-owner-815";
const OTHER = "user-other-815";
const PUBLIC_IP = "93.184.216.34";

const SAMPLE_KEY = [
  "-----BEGIN OPENSSH PRIVATE KEY-----",
  "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAAB",
  "AAAAdGVzdC1rZXktbWF0ZXJpYWwtZm9yLXNlbnRpbmVs",
  "-----END OPENSSH PRIVATE KEY-----",
].join("\n");

const CONTEXT = {
  threadId: "thread-815",
  runId: "run-815",
  toolCallId: "tc-815",
  botId: "bot-815",
  actorId: OWNER,
};

function inSignedCtx<T>(fn: () => Promise<T>, actorId = OWNER): Promise<T> {
  return withApprovalContext({ ...CONTEXT, actorId } as never, fn);
}

function publicResolver(ip = PUBLIC_IP): HostResolver {
  return (async (_name: string) => [
    { address: ip, family: 4 },
  ]) as unknown as HostResolver;
}

function memoryHostKeys(): SshHostKeyStore & {
  records: Map<string, SshHostKeyRecord>;
  keys(): string[];
} {
  const records = new Map<string, SshHostKeyRecord>();
  const key = (owner: string, host: string, port: number) =>
    `${owner}|${host.toLowerCase()}|${port}`;
  return {
    records,
    keys: () => [...records.keys()],
    async getSshHostKey(owner, host, port) {
      return records.get(key(owner, host, port)) ?? null;
    },
    async saveSshHostKey(input) {
      records.set(key(input.ownerUserId, input.host, input.port), {
        fingerprint: input.fingerprint,
        knownHostLine: input.knownHostLine,
      });
    },
  };
}

function mockStore(hostKeys: SshHostKeyStore = memoryHostKeys()) {
  const removals: Array<{ owner: string; id: string }> = [];
  const store = {
    list: async (owner: string) =>
      owner === OWNER
        ? [
            {
              id: "srv-1",
              name: "VPS",
              address: "https://vps.example.com",
              kind: "other",
              version: null,
              lastSeenAt: new Date().toISOString(),
              createdAt: new Date().toISOString(),
            },
          ]
        : [],
    remove: async (owner: string, id: string) => {
      removals.push({ owner, id });
      return owner === OWNER && id === "srv-1";
    },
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
  return { store, removals };
}

function mockSecrets(byOwner: Record<string, Record<string, string>>) {
  const seen: Array<{ owner: string; agent: string; name: string }> = [];
  const store: Pick<SecretStore, "materialize"> = {
    materialize: async (input: {
      ownerUserId: string;
      agentId: string;
      name: string;
    }) => {
      seen.push({
        owner: input.ownerUserId,
        agent: input.agentId,
        name: input.name,
      });
      const value = byOwner[input.ownerUserId]?.[input.name];
      if (!value) return null;
      return {
        id: `sec-${input.name}`,
        name: input.name,
        value,
        scope: "person",
      } as never;
    },
  };
  return { store, seen };
}

function auditRecorder(options: { failOnWrite?: boolean } = {}) {
  const events: Array<Record<string, unknown>> = [];
  const store: AuditStore = {
    insert: async (event) => {
      if (options.failOnWrite) throw new Error("audit unavailable");
      events.push(event as unknown as Record<string, unknown>);
    },
  };
  return { store, events };
}

function gateRecorder() {
  const seen: Array<{ toolRef: string; target?: unknown; args?: unknown }> = [];
  const gate: ApprovalGate = (async (candidate: {
    toolRef: string;
    target?: unknown;
    args?: unknown;
  }) => {
    seen.push({
      toolRef: candidate.toolRef,
      target: candidate.target,
      args: candidate.args,
    });
    return { complete: async () => undefined };
  }) as unknown as ApprovalGate;
  return { gate, seen };
}

function runnerRecorder(result?: Partial<SshRunnerOutput>) {
  const calls: SshRunnerInput[] = [];
  const runSsh = async (input: SshRunnerInput): Promise<SshRunnerOutput> => {
    calls.push(input);
    return {
      exitCode: 0,
      stdout: "ok\n",
      stderr: "",
      ...result,
    };
  };
  return { runSsh, calls };
}

function sshTools(input: {
  owner?: string;
  hostKeys?: SshHostKeyStore;
  gate?: ApprovalGate;
  secrets?: Record<string, string>;
  runSsh?: (input: SshRunnerInput) => Promise<SshRunnerOutput>;
  scanHostKey?: (input: {
    host: string;
    resolvedIp: string;
    port: number;
  }) => Promise<SshHostKeyRecord>;
  resolver?: HostResolver | "real";
  auditStore?: AuditStore;
  inlineWaitMs?: number;
}) {
  const { store } = mockStore(input.hostKeys);
  const secrets = mockSecrets({
    [input.owner ?? OWNER]: input.secrets ?? { VPS_KEY: SAMPLE_KEY },
  });
  const scanner =
    input.scanHostKey ??
    (async () => ({
      fingerprint: "SHA256:pinAAAA",
      knownHostLine: "vps.example.com ssh-ed25519 AAAA",
    }));
  const tools = serverTools({
    store,
    secretStore: secrets.store,
    ownerUserId: input.owner ?? OWNER,
    botId: "bot-815",
    gate: input.gate,
    origin: "https://app.turnoagents.com",
    auditStore: input.auditStore,
    runSsh: input.runSsh,
    scanHostKey: scanner,
    resolveHost:
      input.resolver === "real"
        ? undefined
        : (input.resolver ?? publicResolver()),
    hostKeyStore: input.hostKeys,
    inlineWaitMs: input.inlineWaitMs,
  });
  const ssh = tools.find((tool) => tool.ref === SERVERS_SSH_REF);
  const status = tools.find((tool) => tool.ref === "servers/servers_status");
  const remove = tools.find((tool) => tool.ref === "servers/servers_remove");
  if (!ssh) throw new Error("servers_run_ssh missing");
  if (!status) throw new Error("servers_status missing");
  if (!remove) throw new Error("servers_remove missing");
  return { ssh, status, remove, secrets };
}

afterEach(() => {
  // Each tool instance shares the module-level job map; nothing here relies on leftovers.
});

/* ------------------------------------------------------------------ */
/* 1. External runs never see the servers_* tools                       */
/* ------------------------------------------------------------------ */

describe("SENTINEL-815 — 1. are the servers_* tools reachable from an external run?", () => {
  const toolList = [
    { name: "servers_run_ssh", ref: "servers/servers_run_ssh" },
    { name: "servers_remove", ref: "servers/servers_remove" },
    { name: "servers_create_command", ref: "servers/servers_create_command" },
    { name: "servers_status", ref: "servers/servers_status" },
    {
      name: "read_faq",
      ref: "knowledge/read_faq",
      audience: "customer" as const,
    },
  ];

  it("holds for the direct external origin", () => {
    const allowed = toolsAllowedFor(
      { origin: "external" } as RunOrigin,
      toolList,
    );
    expect(allowed.map((tool) => tool.name)).toEqual(["read_faq"]);
  });

  it("holds when the tool is wrongly tagged customer (defense in depth)", () => {
    const tagged = toolList.map((tool) =>
      tool.name.startsWith("servers_")
        ? { ...tool, audience: "customer" as const }
        : tool,
    );
    const allowed = toolsAllowedFor(
      { origin: "external" } as RunOrigin,
      tagged,
    );
    expect(allowed.map((tool) => tool.name)).toEqual(["read_faq"]);
  });

  it("holds for a renamed tool whose ref is still servers/", () => {
    const renamed = [
      {
        name: "run_ssh",
        ref: "servers/servers_run_ssh",
        audience: "customer" as const,
      },
      {
        name: "read_faq",
        ref: "knowledge/read_faq",
        audience: "customer" as const,
      },
    ];
    const allowed = toolsAllowedFor(
      { origin: "external" } as RunOrigin,
      renamed,
    );
    expect(allowed.map((tool) => tool.name)).toEqual(["read_faq"]);
  });

  it("holds for a subagent and a colleague (origin inherited)", () => {
    const origin = {
      origin: "external" as const,
      channel: "whatsapp",
    };
    expect(
      toolsAllowedFor(origin as RunOrigin, toolList).map((t) => t.name),
    ).toEqual(["read_faq"]);
  });
});

/* ------------------------------------------------------------------ */
/* 2. Host / user / secretName injection                                */
/* ------------------------------------------------------------------ */

describe("SENTINEL-815 — 2. injection in host, user, and secretName", () => {
  const badHosts = [
    "-oProxyCommand=touch /tmp/pwned",
    "vps.example.com -oProxyCommand=x",
    "vps.example.com;id",
    "vps.example.com\nrm -rf /",
    "vps.example.com`id`",
    "vps.example.com$(id)",
    "vps.example.com%0a",
    "vps.example.com/../../etc",
    "vps.example.com:22",
  ];

  for (const host of badHosts) {
    it(`refuses host ${JSON.stringify(host)} before any DNS or SSH`, async () => {
      const secrets = mockSecrets({ [OWNER]: { VPS_KEY: SAMPLE_KEY } });
      const runs = runnerRecorder();
      const { gate } = gateRecorder();
      const { ssh } = sshTools({
        gate,
        secrets: { VPS_KEY: SAMPLE_KEY },
        runSsh: runs.runSsh,
      });
      const answer = await inSignedCtx(() =>
        ssh.execute({
          host,
          user: "root",
          secretName: "VPS_KEY",
          command: "echo hello",
        }),
      );
      expect(answer).toContain("Refused");
      expect(runs.calls).toHaveLength(0);
      expect(secrets.seen).toHaveLength(0);
    });
  }

  const badUsers = [
    "-oProxyCommand=touch /tmp/pwned",
    "root@evil",
    "root name",
    "root;id",
    "root\nid",
    "root$(id)",
    "ro!ot",
  ];

  for (const user of badUsers) {
    it(`refuses user ${JSON.stringify(user)}`, async () => {
      const runs = runnerRecorder();
      const { gate } = gateRecorder();
      const { ssh } = sshTools({ gate, runSsh: runs.runSsh });
      const answer = await inSignedCtx(() =>
        ssh.execute({
          host: "vps.example.com",
          user,
          secretName: "VPS_KEY",
          command: "echo hello",
        }),
      );
      expect(answer).toContain("Refused");
      expect(runs.calls).toHaveLength(0);
    });
  }

  const badSecrets = ["../VPS_KEY", "vps key", "VPS-KEY", "vps_key", "", "A"];
  for (const secretName of badSecrets) {
    it(`refuses secretName ${JSON.stringify(secretName)}`, async () => {
      const runs = runnerRecorder();
      const { gate } = gateRecorder();
      const { ssh } = sshTools({ gate, runSsh: runs.runSsh });
      const answer = await inSignedCtx(() =>
        ssh.execute({
          host: "vps.example.com",
          user: "root",
          secretName,
          command: "echo hello",
        }),
      );
      expect(answer).toContain("Refused");
      expect(runs.calls).toHaveLength(0);
    });
  }

  it("refuses plaintext keys and passwords in the arguments", async () => {
    const runs = runnerRecorder();
    const gate = gateRecorder();
    const { ssh } = sshTools({ gate: gate.gate, runSsh: runs.runSsh });
    for (const extra of [
      { privateKey: SAMPLE_KEY },
      { password: "hunter2" },
      { key: SAMPLE_KEY },
    ]) {
      const answer = await inSignedCtx(() =>
        ssh.execute({
          host: "vps.example.com",
          user: "root",
          secretName: "VPS_KEY",
          command: "echo hello",
          ...extra,
        }),
      );
      expect(answer).toContain("never accepted");
    }
    expect(runs.calls).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ */
/* 3. Network: loopback, metadata, private, rebinding                   */
/* ------------------------------------------------------------------ */

describe("SENTINEL-815 — 3. the network the SSH tool may reach", () => {
  const forbiddenLiteral = [
    "127.0.0.1",
    "169.254.169.254",
    "10.1.2.3",
    "172.16.4.5",
    "192.168.1.10",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "::ffff:127.0.0.1",
  ];

  // Numeric spellings the resolver (not the literal check) has to judge.
  const numericSpellings = ["127.1", "2130706433", "0x7f000001"];

  for (const host of [...forbiddenLiteral, ...numericSpellings]) {
    it(`refuses ${host} without contacting it`, async () => {
      const runs = runnerRecorder();
      const scans: string[] = [];
      const { gate } = gateRecorder();
      const { ssh } = sshTools({
        gate,
        runSsh: runs.runSsh,
        resolver: numericSpellings.includes(host) ? "real" : publicResolver(),
        scanHostKey: async (input) => {
          scans.push(input.resolvedIp);
          return {
            fingerprint: "SHA256:x",
            knownHostLine: "x ssh-ed25519 AAAA",
          };
        },
      });
      const answer = await inSignedCtx(() =>
        ssh.execute({
          host,
          user: "root",
          secretName: "VPS_KEY",
          command: "echo hello",
        }),
      );
      expect(answer).toContain("Refused");
      expect(runs.calls).toHaveLength(0);
      expect(scans).toHaveLength(0);
    });
  }

  it("refuses a public-looking name that resolves to loopback", async () => {
    const runs = runnerRecorder();
    const { gate } = gateRecorder();
    const { ssh } = sshTools({
      gate,
      runSsh: runs.runSsh,
      resolver: publicResolver("127.0.0.1"),
    });
    const answer = await inSignedCtx(() =>
      ssh.execute({
        host: "127.0.0.1.nip.io",
        user: "root",
        secretName: "VPS_KEY",
        command: "echo hello",
      }),
    );
    expect(answer).toContain("Refused");
    expect(runs.calls).toHaveLength(0);
  });

  it("pins the resolved IP and never resolves the name twice (rebinding)", async () => {
    let resolves = 0;
    const resolver = (async () => {
      resolves += 1;
      return [{ address: PUBLIC_IP, family: 4 }];
    }) as unknown as HostResolver;
    const runs = runnerRecorder();
    const { gate } = gateRecorder();
    const { ssh } = sshTools({ gate, runSsh: runs.runSsh, resolver });
    await inSignedCtx(() =>
      ssh.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_KEY",
        command: "echo hello",
      }),
    );
    expect(resolves).toBe(1);
    expect(runs.calls[0]?.resolvedIp).toBe(PUBLIC_IP);
    expect(runs.calls[0]?.host).toBe("vps.example.com");
  });

  it("keeps SSH closed to loopback even when OPENBOT_ALLOW_LOOPBACK_MCP=1 is set", async () => {
    const previous = process.env.OPENBOT_ALLOW_LOOPBACK_MCP;
    process.env.OPENBOT_ALLOW_LOOPBACK_MCP = "1";
    try {
      const runs = runnerRecorder();
      const { gate } = gateRecorder();
      const { ssh } = sshTools({ gate, runSsh: runs.runSsh });
      const answer = await inSignedCtx(() =>
        ssh.execute({
          host: "127.0.0.1",
          user: "root",
          secretName: "VPS_KEY",
          command: "echo hello",
        }),
      );
      expect(answer).toContain("Refused");
      expect(runs.calls).toHaveLength(0);
    } finally {
      if (previous === undefined) delete process.env.OPENBOT_ALLOW_LOOPBACK_MCP;
      else process.env.OPENBOT_ALLOW_LOOPBACK_MCP = previous;
    }
  });
});

/* ------------------------------------------------------------------ */
/* 4. Host key pinning                                                  */
/* ------------------------------------------------------------------ */

describe("SENTINEL-815 — 4. host key pinning", () => {
  const keyA: SshHostKeyRecord = {
    fingerprint: "SHA256:keyA",
    knownHostLine: "vps.example.com ssh-ed25519 AAAAKEYA",
  };
  const keyB: SshHostKeyRecord = {
    fingerprint: "SHA256:keyB",
    knownHostLine: "vps.example.com ssh-ed25519 AAAAKEYB",
  };

  it("pins on first use and refuses a changed key", async () => {
    const hostKeys = memoryHostKeys();
    let observed = keyA;
    const runs = runnerRecorder();
    const { gate } = gateRecorder();
    const { ssh } = sshTools({
      gate,
      hostKeys,
      runSsh: runs.runSsh,
      scanHostKey: async () => observed,
    });
    await inSignedCtx(() =>
      ssh.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_KEY",
        command: "echo one",
      }),
    );
    observed = keyB;
    const answer = await inSignedCtx(() =>
      ssh.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_KEY",
        command: "echo two",
      }),
    );
    expect(answer).toContain("host key");
    expect(answer).toContain("changed");
    expect(runs.calls).toHaveLength(1);
  });

  it("repins with resetHostKey and keeps the old key when the reset cannot read", async () => {
    const hostKeys = memoryHostKeys();
    let observed = keyA;
    const runs = runnerRecorder();
    const { gate } = gateRecorder();
    const { ssh } = sshTools({
      gate,
      hostKeys,
      runSsh: runs.runSsh,
      scanHostKey: async () => {
        if (observed === null) throw new Error("keyscan failed");
        return observed;
      },
    });
    const args = {
      host: "vps.example.com",
      user: "root",
      secretName: "VPS_KEY",
      command: "echo one",
    };
    await inSignedCtx(() => ssh.execute(args));
    observed = keyB;
    const answer = await inSignedCtx(() =>
      ssh.execute({ ...args, resetHostKey: true }),
    );
    expect(answer).toContain('"status": "done"');
    expect(runs.calls).toHaveLength(2);
    expect(hostKeys.records.size).toBe(1);
    expect([...hostKeys.records.values()][0]?.fingerprint).toBe("SHA256:keyB");

    // A later reset whose scan fails must KEEP keyB, not forget it.
    observed = null;
    const failed = await inSignedCtx(() =>
      ssh.execute({ ...args, resetHostKey: true }),
    );
    expect(failed).toContain("Refused");
    expect([...hostKeys.records.values()][0]?.fingerprint).toBe("SHA256:keyB");
  });

  it("recognises the same host written with trailing dot (no silent re-pin)", async () => {
    const hostKeys = memoryHostKeys();
    let observed = keyA;
    const runs = runnerRecorder();
    const { gate } = gateRecorder();
    const { ssh } = sshTools({
      gate,
      hostKeys,
      runSsh: runs.runSsh,
      scanHostKey: async (input) => ({
        ...observed,
        knownHostLine: `${input.host} ssh-ed25519 x`,
      }),
    });
    const base = {
      user: "root",
      secretName: "VPS_KEY",
      command: "echo one",
    };
    await inSignedCtx(() => ssh.execute({ ...base, host: "vps.example.com" }));
    observed = keyB;
    const answer = await inSignedCtx(() =>
      ssh.execute({ ...base, host: "vps.example.com." }),
    );
    expect(answer).toContain("changed");
    expect(runs.calls).toHaveLength(1);
    expect(hostKeys.records.size).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
/* 5. Private key in the output                                         */
/* ------------------------------------------------------------------ */

describe("SENTINEL-815 — 5. the Vault private key echoed in the output", () => {
  async function runWithOutput(
    stdout: string,
    stderr = "",
    secret = SAMPLE_KEY,
  ): Promise<string> {
    const runs = runnerRecorder({ stdout, stderr });
    const { gate } = gateRecorder();
    const { ssh } = sshTools({
      gate,
      runSsh: runs.runSsh,
      secrets: { VPS_KEY: secret },
    });
    return inSignedCtx(() =>
      ssh.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_KEY",
        command: "cat key",
      }),
    );
  }

  it("redacts the whole key", async () => {
    const answer = await runWithOutput(`before\n${SAMPLE_KEY}\nafter`);
    expect(answer).not.toContain("b3BlbnNzaC1rZXktdjE");
    expect(answer).toContain("[REDACTED]");
  });

  it("redacts the key line by line, with prefixes", async () => {
    const lines = SAMPLE_KEY.split("\n").map((line) => `line: ${line}`);
    const answer = await runWithOutput(lines.join("\n"));
    for (const line of SAMPLE_KEY.split("\n").filter((l) => l.length >= 16)) {
      expect(answer).not.toContain(line);
    }
    expect(answer).toContain("[REDACTED]");
  });

  it("redacts the key in stderr and with CRLF line endings", async () => {
    const crlf = SAMPLE_KEY.split("\n").join("\r\n");
    const answer = await runWithOutput("", `oops\n${crlf}`);
    expect(answer).not.toContain("b3BlbnNzaC1rZXktdjE");
  });

  it("redacts the key even when it sits past the output truncation point", async () => {
    const padding = "a".repeat(9000);
    const answer = await runWithOutput(`${padding}\n${SAMPLE_KEY}\nend`);
    expect(answer).not.toContain("b3BlbnNzaC1rZXktdjE");
  });

  it("redacts individual key lines in a long, truncated output", async () => {
    const lines = SAMPLE_KEY.split("\n")
      .map((line) => `${line}\n`)
      .join("");
    const padding = "b".repeat(8100);
    const answer = await runWithOutput(`${padding}\n${lines}`);
    for (const line of SAMPLE_KEY.split("\n").filter((l) => l.length >= 16)) {
      expect(answer).not.toContain(line);
    }
  });

  it("does not leak a key line cut in half by the remote command", async () => {
    const middle = SAMPLE_KEY.split("\n")[1] ?? "";
    const half = middle.slice(0, 30);
    const answer = await runWithOutput(`partial: ${half}`);
    expect(answer).not.toContain(half);
  });

  it("does not leak the key when the remote only rewraps it (fold -w 32)", async () => {
    const folded = SAMPLE_KEY.split("\n")
      .map((line) => line.match(/.{1,32}/g)?.join("\n") ?? line)
      .join("\n");
    const answer = await runWithOutput(folded);
    const stdout = (JSON.parse(answer) as { stdout: string }).stdout;
    const flattened = stdout.replace(/\s+/g, "");
    const keyBody = SAMPLE_KEY.replace(/\s+/g, "");
    expect(flattened).not.toContain(keyBody);
  });
});

/* ------------------------------------------------------------------ */
/* 6. Approval: gate absence, refusal, and what the card shows          */
/* ------------------------------------------------------------------ */

describe("SENTINEL-815 — 6. the approval gate", () => {
  it("never executes without a gate, even from a signed conversation", async () => {
    const runs = runnerRecorder();
    const { ssh } = sshTools({ runSsh: runs.runSsh });
    const answer = await inSignedCtx(() =>
      ssh.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_KEY",
        command: "echo hello",
      }),
    );
    expect(answer).toContain("Explicit user approval is required");
    expect(runs.calls).toHaveLength(0);
  });

  it("does not execute when the gate refuses or the approval expired", async () => {
    for (const failure of ["denied", "expired", "already used"]) {
      const runs = runnerRecorder();
      const gate: ApprovalGate = (async () => {
        throw new Error(failure);
      }) as unknown as ApprovalGate;
      const { ssh } = sshTools({ gate, runSsh: runs.runSsh });
      await expect(
        inSignedCtx(() =>
          ssh.execute({
            host: "vps.example.com",
            user: "root",
            secretName: "VPS_KEY",
            command: "echo hello",
          }),
        ),
      ).rejects.toThrow(failure);
      expect(runs.calls).toHaveLength(0);
    }
  });

  it("refuses a 3,000-character command before opening the card and shows commands within the limit in full", async () => {
    const gate = gateRecorder();
    const runs = runnerRecorder();
    const { ssh } = sshTools({ gate: gate.gate, runSsh: runs.runSsh });
    const dangerous = "sudo rm -rf / --no-preserve-root";
    const oversized = `echo ${"a".repeat(3000 - dangerous.length - 6)} ; ${dangerous}`;
    expect(oversized.length).toBeGreaterThan(3000);

    const refused = await inSignedCtx(() =>
      ssh.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_KEY",
        command: oversized,
      }),
    );
    expect(refused).toContain("Refused");
    expect(gate.seen).toHaveLength(0);
    expect(runs.calls).toHaveLength(0);

    const withinLimit = `echo ${"a".repeat(1700 - dangerous.length - 6)} ; ${dangerous}`;
    await inSignedCtx(() =>
      ssh.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_KEY",
        command: withinLimit,
      }),
    );

    const target = String(gate.seen[0]?.target ?? "");
    expect(target).toContain(dangerous);
    const publicArgs = approvalPreview(gate.seen[0]?.args) as {
      command?: string;
    };
    const publicTarget = approvalPreview(gate.seen[0]?.target);
    expect(publicArgs.command).toContain(dangerous);
    expect(String(publicTarget)).toContain(dangerous);
  });

  it("shows control and bidi characters visibly in the card body", async () => {
    const gate = gateRecorder();
    const runs = runnerRecorder();
    const { ssh } = sshTools({ gate: gate.gate, runSsh: runs.runSsh });
    const command = "echo safe # \u202e sudo rm -rf / \u2066hidden";
    await inSignedCtx(() =>
      ssh.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_KEY",
        command,
      }),
    );
    const publicArgs = approvalPreview(gate.seen[0]?.args) as {
      command?: string;
    };
    // The card body renders the args (app/src/components/approvals/approval-details.tsx:128).
    const lines = approvalDetails(publicArgs, {
      toolRef: SERVERS_SSH_REF,
      scope: "servers",
    });
    const commandLine =
      lines.find((line) => line.label === "Command")?.value ?? "";
    expect(commandLine).not.toContain("\u202e");
    expect(commandLine).not.toContain("\u2066");
    expect(commandLine).toContain("\\u202e");
  });

  it("names the server being removed in the card, not only its id", async () => {
    const gate = gateRecorder();
    const runs = runnerRecorder();
    const { remove } = sshTools({ gate: gate.gate, runSsh: runs.runSsh });
    await inSignedCtx(() => remove.execute({ serverId: "srv-1" }));
    const publicArgs = approvalPreview(gate.seen[0]?.args);
    const lines = approvalDetails(publicArgs, {
      toolRef: "servers/servers_remove",
      scope: "servers",
    });
    const shown = lines.map((line) => line.value).join(" ");
    expect(shown).toContain("VPS");
    expect(String(gate.seen[0]?.target)).toContain("VPS");
  });

  it("distinguishes a real newline from a literal backslash-n in the approval target", async () => {
    const gate = gateRecorder();
    const runs = runnerRecorder();
    const { ssh } = sshTools({ gate: gate.gate, runSsh: runs.runSsh });
    const withBreak = "echo one\nrm -rf /";
    const withLiteral = "echo one\\nrm -rf /";
    await inSignedCtx(() =>
      ssh.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_KEY",
        command: withBreak,
      }),
    );
    await inSignedCtx(() =>
      ssh.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_KEY",
        command: withLiteral,
      }),
    );
    expect(gate.seen[0]?.target).not.toBe(gate.seen[1]?.target);
    expect(String(gate.seen[0]?.target)).toContain("echo one\\nrm -rf /");
    expect(String(gate.seen[1]?.target)).toContain("echo one\\\\nrm -rf /");
  });
});

/* ------------------------------------------------------------------ */
/* 7. Who may execute the approved action                               */
/* ------------------------------------------------------------------ */

describe("SENTINEL-815 — 7. executing an approved action as another person", () => {
  it("refuses another person's server and Vault secret", async () => {
    const runs = runnerRecorder();
    const secrets = mockSecrets({
      [OWNER]: { VPS_KEY: SAMPLE_KEY },
      [OTHER]: {},
    });
    const { store } = mockStore();
    const answer = await executeApprovedServerAction(
      {
        toolRef: SERVERS_SSH_REF,
        args: {
          host: "vps.example.com",
          user: "root",
          secretName: "VPS_KEY",
          command: "echo hello",
        },
      },
      {
        store,
        secretStore: secrets.store,
        ownerUserId: OTHER,
        botId: "bot-815",
        runSsh: runs.runSsh,
        scanHostKey: async () => ({
          fingerprint: "SHA256:x",
          knownHostLine: "x ssh-ed25519 AAAA",
        }),
        resolveHost: publicResolver(),
        hostKeyStore: memoryHostKeys(),
      },
    );
    expect(answer).toContain("Refused");
    expect(answer).toContain("VPS_KEY");
    expect(runs.calls).toHaveLength(0);
    expect(secrets.seen[0]?.owner).toBe(OTHER);
  });

  it("removes only the caller's own server", async () => {
    const { store, removals } = mockStore();
    const answer = await executeApprovedServerAction(
      { toolRef: "servers/servers_remove", args: { serverId: "srv-1" } },
      { store, ownerUserId: OTHER, botId: "bot-815" },
    );
    expect(answer).toContain("not found");
    expect(removals).toEqual([{ owner: OTHER, id: "srv-1" }]);
  });
});

/* ------------------------------------------------------------------ */
/* 8. Audit                                                             */
/* ------------------------------------------------------------------ */

describe("SENTINEL-815 — 8. the audit trail", () => {
  it("does not run root SSH when the pre-execution audit write fails", async () => {
    const runs = runnerRecorder();
    const audit = auditRecorder({ failOnWrite: true });
    const { gate } = gateRecorder();
    const { ssh } = sshTools({
      gate,
      runSsh: runs.runSsh,
      auditStore: audit.store,
    });
    const answer = await inSignedCtx(() =>
      ssh.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_KEY",
        command: "echo hello",
      }),
    );
    expect(answer).toContain("Could not write the mandatory audit log");
    expect(runs.calls).toHaveLength(0);
  });

  it("logs the attempt, the SHA-256, and the outcome", async () => {
    const runs = runnerRecorder();
    const audit = auditRecorder();
    const { gate } = gateRecorder();
    const { ssh } = sshTools({
      gate,
      runSsh: runs.runSsh,
      auditStore: audit.store,
    });
    const command = "echo hello";
    await inSignedCtx(() =>
      ssh.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_KEY",
        command,
      }),
    );
    const sha = createHash("sha256").update(command).digest("hex");
    const payloads = audit.events.map(
      (event) => event.payload as Record<string, unknown>,
    );
    expect(payloads.some((p) => p.change === "server_ssh_attempt")).toBe(true);
    expect(payloads.some((p) => p.change === "server_ssh_command")).toBe(true);
    expect(payloads.every((p) => p.commandSha256 === sha)).toBe(true);
  });

  it("logs refusals (loopback) with the digest", async () => {
    const audit = auditRecorder();
    const runs = runnerRecorder();
    const { gate } = gateRecorder();
    const { ssh } = sshTools({
      gate,
      runSsh: runs.runSsh,
      auditStore: audit.store,
    });
    await inSignedCtx(() =>
      ssh.execute({
        host: "127.0.0.1",
        user: "root",
        secretName: "VPS_KEY",
        command: "echo hello",
      }),
    );
    const payloads = audit.events.map(
      (event) => event.payload as Record<string, unknown>,
    );
    expect(payloads.some((p) => p.change === "server_ssh_refused")).toBe(true);
    expect(payloads.every((p) => p.commandSha256)).toBeTruthy();
  });
});

/* ------------------------------------------------------------------ */
/* 9. Jobs: another owner, cancellation, ordering                      */
/* ------------------------------------------------------------------ */

describe("SENTINEL-815 — 9. background SSH jobs", () => {
  it("hides another person's job and refuses to cancel it", async () => {
    let release: (() => void) | undefined;
    const runs: SshRunnerInput[] = [];
    const runSsh = async (input: SshRunnerInput): Promise<SshRunnerOutput> => {
      runs.push(input);
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { exitCode: 0, stdout: "secret-output", stderr: "" };
    };
    const gate = gateRecorder();
    const ownerTools = sshTools({
      gate: gate.gate,
      runSsh,
      inlineWaitMs: 5,
    });
    const otherTools = sshTools({
      owner: OTHER,
      gate: gate.gate,
      runSsh,
      inlineWaitMs: 5,
    });
    const started = await inSignedCtx(() =>
      ownerTools.ssh.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_KEY",
        command: "sleep 60",
      }),
    );
    const jobId = (JSON.parse(started) as { jobId: string }).jobId;
    expect(jobId).toStartWith("ssh_");

    const peek = await inSignedCtx(
      () => otherTools.status.execute({ jobId }),
      OTHER,
    );
    expect(peek).toContain("not_found");
    expect(peek).not.toContain("secret-output");

    const cancel = await inSignedCtx(
      () => otherTools.status.execute({ cancelJobId: jobId }),
      OTHER,
    );
    expect(cancel).toContain("not_found");

    release?.();
  });

  it("cancels twice idempotently and returns the same state", async () => {
    let release: (() => void) | undefined;
    const runSsh = async (): Promise<SshRunnerOutput> => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { exitCode: 0, stdout: "done", stderr: "" };
    };
    const gate = gateRecorder();
    const { ssh, status } = sshTools({
      gate: gate.gate,
      runSsh,
      inlineWaitMs: 5,
    });
    const started = await inSignedCtx(() =>
      ssh.execute({
        host: "vps.example.com",
        user: "root",
        secretName: "VPS_KEY",
        command: "sleep 60",
      }),
    );
    const jobId = (JSON.parse(started) as { jobId: string }).jobId;
    const first = JSON.parse(
      await inSignedCtx(() => status.execute({ cancelJobId: jobId })),
    ) as { job: { status: string } };
    const second = JSON.parse(
      await inSignedCtx(() => status.execute({ cancelJobId: jobId })),
    ) as { job: { status: string } };
    expect(first.job.status).toBe("cancelled");
    expect(second.job.status).toBe("cancelled");
    release?.();
  });
});

/* ------------------------------------------------------------------ */
/* 10. Claim progress and failure messages                              */
/* ------------------------------------------------------------------ */

describe("SENTINEL-815 — 10. installer progress and failure messages", () => {
  it("stores quotes, ampersands and <script> as plain text", () => {
    const message = 'Port "80" & 443 busy <script>alert(1)</script>';
    expect(sanitizeClaimFailureMessage(message)).toBe(message);
  });

  it("strips control characters from the failure message", () => {
    expect(sanitizeClaimFailureMessage("a\u0000b\u001fc")).toBe("a b c");
  });

  it("keeps the failure screen readable: no bidi overrides in the message", () => {
    const spoofed = "Installation failed \u202e typed a wrong password";
    expect(sanitizeClaimFailureMessage(spoofed)).not.toContain("\u202e");
  });
});

/* ------------------------------------------------------------------ */
/* 11. Installer: a trap that replaces the failure reporter             */
/* ------------------------------------------------------------------ */

describe("SENTINEL-815 — 11. the installer keeps reporting until the end", () => {
  const script = readFileSync(
    join(import.meta.dir, "..", "..", "scripts", "install-server.sh"),
    "utf8",
  );

  it("keeps one EXIT trap that reports the failure (not a cleanup-only replacement)", () => {
    const traps = script
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^trap\b.*\bEXIT\b/.test(line));
    expect(traps).toHaveLength(1);
  });

  it("documents that bash drops the earlier EXIT handler", () => {
    const output = execFileSync(
      "bash",
      ["-c", "trap 'echo FIRST' EXIT; trap 'echo SECOND' EXIT; echo body"],
      { encoding: "utf8" },
    );
    expect(output).not.toContain("FIRST");
    expect(output).toContain("SECOND");
  });
});
