/**
 * SENTINEL-815 — the PostgreSQL side of the external server delivery: pinned host keys and installer
 * progress. The unit proofs live in sentinel-815-attacks.test.ts; this one proves the rows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import {
  accountServers,
  serverClaims,
  serverSshHostKeys,
} from "../src/db/schema/servers";
import {
  createAccountServerStore,
  sanitizeClaimFailureMessage,
} from "../src/servers/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const owner = `sent-815-owner-${suite}`;
const other = `sent-815-other-${suite}`;
const store = createAccountServerStore({ database });

beforeAll(async () => {
  await database.insert(users).values([
    {
      id: owner,
      email: `${owner}@example.test`,
      name: "Dona",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: other,
      email: `${other}@example.test`,
      name: "Outra",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ]);
});

afterAll(async () => {
  await database
    .delete(serverClaims)
    .where(eq(serverClaims.ownerUserId, owner));
  await database
    .delete(serverClaims)
    .where(eq(serverClaims.ownerUserId, other));
  await database
    .delete(accountServers)
    .where(eq(accountServers.ownerUserId, owner));
  await database
    .delete(accountServers)
    .where(eq(accountServers.ownerUserId, other));
  await database
    .delete(serverSshHostKeys)
    .where(eq(serverSshHostKeys.ownerUserId, owner));
  await database
    .delete(serverSshHostKeys)
    .where(eq(serverSshHostKeys.ownerUserId, other));
  await database.delete(users).where(eq(users.id, owner));
  await database.delete(users).where(eq(users.id, other));
  await database.$client.end({ timeout: 5 });
});

async function freshClaim(): Promise<string> {
  const claim = await store.createClaim(
    owner,
    {},
    { origin: "https://app.turnoagents.com" },
  );
  return claim.claim;
}

describe("SENTINEL-815 — pinned host keys in PostgreSQL", () => {
  test("is case-insensitive and updates in place", async () => {
    await store.saveSshHostKey({
      ownerUserId: owner,
      host: "VPS.Example.com",
      port: 22,
      fingerprint: "SHA256:first",
      knownHostLine: "vps.example.com ssh-ed25519 AAAA",
    });
    const read = await store.getSshHostKey(owner, "vps.example.com", 22);
    expect(read?.fingerprint).toBe("SHA256:first");
    await store.saveSshHostKey({
      ownerUserId: owner,
      host: "vps.example.com",
      port: 22,
      fingerprint: "SHA256:second",
      knownHostLine: "vps.example.com ssh-ed25519 BBBB",
    });
    const rows = await database
      .select()
      .from(serverSshHostKeys)
      .where(eq(serverSshHostKeys.ownerUserId, owner));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.fingerprint).toBe("SHA256:second");
  });

  test("is isolated by owner and by port", async () => {
    await store.saveSshHostKey({
      ownerUserId: other,
      host: "vps.example.com",
      port: 22,
      fingerprint: "SHA256:other",
      knownHostLine: "vps.example.com ssh-ed25519 CCCC",
    });
    expect(
      (await store.getSshHostKey(other, "vps.example.com", 22))?.fingerprint,
    ).toBe("SHA256:other");
    expect(
      (await store.getSshHostKey(owner, "vps.example.com", 22))?.fingerprint,
    ).toBe("SHA256:second");
    // Port is part of the identity: the same host on another port is a different endpoint.
    await store.saveSshHostKey({
      ownerUserId: owner,
      host: "vps.example.com",
      port: 2222,
      fingerprint: "SHA256:port2222",
      knownHostLine: "vps.example.com ssh-ed25519 DDDD",
    });
    expect(
      (await store.getSshHostKey(owner, "vps.example.com", 2222))?.fingerprint,
    ).toBe("SHA256:port2222");
  });

  test("normalizes trailing dot on host so it updates the same pin (one row)", async () => {
    await store.saveSshHostKey({
      ownerUserId: owner,
      host: "dotted.example.com",
      port: 22,
      fingerprint: "SHA256:dotted-A",
      knownHostLine: "dotted.example.com ssh-ed25519 EEEE",
    });
    await store.saveSshHostKey({
      ownerUserId: owner,
      host: "dotted.example.com.",
      port: 22,
      fingerprint: "SHA256:dotted-B",
      knownHostLine: "dotted.example.com ssh-ed25519 FFFF",
    });
    const rows = (await database.select().from(serverSshHostKeys)).filter(
      (row) => row.host.includes("dotted.example.com"),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.fingerprint).toBe("SHA256:dotted-B");
  });
});

describe("SENTINEL-815 — installer progress in PostgreSQL", () => {
  test("never moves back and keeps a failure until a fresh received", async () => {
    const claim = await freshClaim();
    expect(
      (await store.reportProgress({ claim, step: "received" })).state,
    ).toBe("installing");
    expect((await store.reportProgress({ claim, step: "linking" })).state).toBe(
      "installing",
    );
    // Late installing: refused, stays on linking.
    const late = await store.reportProgress({ claim, step: "installing" });
    expect(late).toEqual({ ok: true, state: "installing", step: "linking" });

    const failed = await store.reportProgress({
      claim,
      state: "failed",
      code: "port_in_use",
      message: 'Port "80" & 443 busy',
    });
    expect(failed).toMatchObject({ state: "failed", code: "port_in_use" });

    // A late installing does NOT clear the failure.
    const afterFailure = await store.reportProgress({
      claim,
      step: "installing",
    });
    expect(afterFailure.state).toBe("failed");

    // Only a new attempt clears it.
    const retry = await store.reportProgress({ claim, step: "received" });
    expect(retry.state).toBe("installing");
    const state = await store.claimState(owner, claim);
    expect(state?.state).toBe("installing");
  });

  test("a claim from another person is not found by claimState", async () => {
    const claim = await freshClaim();
    expect(await store.claimState(other, claim)).toBeNull();
    expect(await store.claimState(owner, claim)).not.toBeNull();
  });

  test("stores the failure message as plain text, without HTML entities", async () => {
    const claim = await freshClaim();
    const message = 'a "quote" & <script>alert(1)</script>';
    await store.reportProgress({
      claim,
      state: "failed",
      code: "install_failed",
      message,
    });
    const state = await store.claimState(owner, claim);
    expect(state?.state).toBe("failed");
    if (state?.state === "failed") {
      expect(state.message).toContain('"quote"');
      expect(state.message).toContain("&");
      expect(state.message).toContain("<script>");
      expect(state.message).not.toContain("&quot;");
      expect(state.message).not.toContain("&amp;");
    }
    expect(sanitizeClaimFailureMessage(message)).toBe(message);
  });

  test("two registers for one claim create exactly one server", async () => {
    const claim = await freshClaim();
    const input = {
      claim,
      address: "https://vps.example.com",
      name: "VPS",
      version: "1.0.0",
      kind: "other" as const,
    };
    const results = await Promise.allSettled([
      store.register(input),
      store.register(input),
    ]);
    const created = results.filter((result) => result.status === "fulfilled");
    const refused = results.filter((result) => result.status === "rejected");
    expect(created).toHaveLength(1);
    expect(refused).toHaveLength(1);
  });

  test("the command for an agent carries the claim past sudo", async () => {
    const created = await store.createClaim(
      owner,
      {},
      {
        origin: "https://app.turnoagents.com",
      },
    );
    const step = created.commandForAgent
      .split("\n")
      .find((line) => line.includes("sudo"));
    expect(step).toBeDefined();
    // `TURNO_CLAIM=... sudo bash ...` loses the variable under sudo's default env_reset.
    expect(step).not.toMatch(/TURNO_CLAIM=.*sudo\s+bash/);
  });
});
