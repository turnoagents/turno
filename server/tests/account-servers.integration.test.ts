import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import { accountServers, serverClaims } from "../src/db/schema/servers";
import {
  CLAIM_TTL_MS,
  ClaimGoneError,
  ClaimLimitError,
  createAccountServerStore,
  MAX_OPEN_CLAIMS,
  normaliseAddress,
  ONLINE_WINDOW_MS,
  ServerAddressError,
} from "../src/servers/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #392 — the account's servers and the one-time claim.
 *
 * THE CLOCK IS INJECTED, and that is what makes the validity rule testable at all: waiting fifteen
 * minutes to prove a claim expires is a test nobody runs. `now` moves; the row does not.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const owner = `servers-owner-${suite}`;
const other = `servers-other-${suite}`;

let clock = new Date("2026-11-21T18:00:00.000Z");
const store = createAccountServerStore({ database, now: () => clock });
/** The origin the store uses when the caller names none, which is this test. */
const DEFAULT_ORIGIN = "https://app.turnoagents.com";

/*
 * ONE OWNER FOR EVERY CASE, so the claims have to go (#478). The limit of five is real now: before
 * the sweep fix it never bit, because the sweep deleted each fresh claim and the count stayed at
 * one. A case that leaves its claims behind makes the next one meet a full account.
 */
afterEach(async () => {
  await database
    .delete(serverClaims)
    .where(eq(serverClaims.ownerUserId, owner));
});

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
  await database.delete(users).where(eq(users.id, owner));
  await database.delete(users).where(eq(users.id, other));
  await database.$client.end({ timeout: 5 });
});

function moveClock(ms: number) {
  clock = new Date(clock.getTime() + ms);
}

describe("the claim", () => {
  test("names an https origin even when the caller says http, except on this machine (#392)", async () => {
    clock = new Date("2026-11-21T18:00:00.000Z");
    // The route hands in the request's origin, and behind a proxy that origin is http for a public
    // host. The command downloads a script and runs it as root, so the store upgrades it.
    const proxy = await store.createClaim(
      owner,
      {},
      {
        origin: "http://app.turnoagents.com",
      },
    );
    expect(proxy.command).toContain(
      "curl -fsSL https://app.turnoagents.com/install-server.sh",
    );
    expect(proxy.command).not.toContain("http://app.turnoagents.com");
    expect(proxy.commandForAgent).not.toContain("http://app.turnoagents.com");

    // Loopback keeps http: it is the person's own machine and there is no path to rewrite.
    const local = await store.createClaim(
      owner,
      {},
      {
        origin: "http://localhost:3001",
      },
    );
    expect(local.command).toContain(
      "curl -fsSL http://localhost:3001/install-server.sh",
    );

    // And with no origin at all, the public https one.
    const none = await store.createClaim(owner, {});
    expect(none.command).toContain(
      "curl -fsSL https://app.turnoagents.com/install-server.sh",
    );
  });

  test("is returned once, stored as a hash, and expires in fifteen minutes", async () => {
    clock = new Date("2026-11-21T18:00:00.000Z");
    const made = await store.createClaim(owner, { name: "VPS da Dona" });

    expect(made.claim.startsWith("tc_")).toBe(true);
    expect(made.expiresInSeconds).toBe(CLAIM_TTL_MS / 1000);
    expect(made.expiresAt).toBe(
      new Date(clock.getTime() + CLAIM_TTL_MS).toISOString(),
    );
    /*
     * THE CLAIM GOES IN THE PIPE, AND `sudo` IS OUTSIDE IT (#392, Nexus/Pixel).
     *
     * `bash -s` reads the script from stdin, and the `echo` feeds that same pipe: the claim is
     * never an argument, and `sudo` elevates the whole pipeline's reader instead of only the last
     * command of it. A line that puts the assignment AFTER the pipe hands it to a shell that has
     * already seen it on the command line — which is what this pins against.
     */
    expect(made.command).toBe(
      `{ echo TURNO_CLAIM=${made.claim}; echo TURNO_ACCOUNT_URL=${DEFAULT_ORIGIN}; curl -fsSL ${DEFAULT_ORIGIN}/install-server.sh; } | sudo bash -s`,
    );
    expect(made.command).not.toContain(`install-server.sh ${made.claim}`);
    expect(made.command).not.toMatch(/\|\s*TURNO_CLAIM=/);
    expect(made.command.indexOf("sudo")).toBeGreaterThan(
      made.command.indexOf("curl"),
    );

    const [row] = await database
      .select()
      .from(serverClaims)
      .where(eq(serverClaims.ownerUserId, owner));
    expect(row?.claimHash).not.toContain(made.claim);
    expect(row?.claimHash).toHaveLength(64);
  });

  test("the agent's steps run the installer with sudo, or it is refused", async () => {
    /*
     * An agent following `commandForAgent` runs each step literally. The installer needs root, so
     * a step without `sudo` fails with a refusal instead of installing — the line has to carry it
     * (#392, Nexus).
     */
    clock = new Date("2026-11-21T18:00:00.000Z");
    // Its own account: a claim here must not spend `owner`'s five-open-claims budget.
    const agentOwner = `agent-owner-${randomUUID().slice(0, 8)}`;
    await database.insert(users).values({
      id: agentOwner,
      email: `${agentOwner}@example.test`,
      name: "Agente",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    let made: Awaited<ReturnType<typeof store.createClaim>>;
    try {
      made = await store.createClaim(agentOwner, { name: "Agente" });
    } finally {
      await database
        .delete(serverClaims)
        .where(eq(serverClaims.ownerUserId, agentOwner));
      await database.delete(users).where(eq(users.id, agentOwner));
    }

    const run = made.commandForAgent
      .split("\n")
      .find((line) => line.startsWith("2. "));
    expect(run).toBeDefined();
    // `sudo env VAR=… bash` so the claim survives sudo's env_reset (#815).
    expect(run).toMatch(
      /\bsudo env TURNO_CLAIM=\S+ TURNO_ACCOUNT_URL=\S+ bash \/tmp\/turno-install\.sh/,
    );
    expect(run).toContain(`TURNO_CLAIM=${made.claim}`);
    // No step may RUN the installer as the plain user; downloading it needs no root.
    for (const line of made.commandForAgent.split("\n")) {
      const runs = /\b(bash|sh)\s+\/tmp\/turno-install\.sh/.test(line);
      if (runs) expect(line).toContain("sudo");
    }
  });

  test("is spent once: a second registration with it is refused", async () => {
    clock = new Date("2026-11-21T18:00:00.000Z");
    const made = await store.createClaim(owner, { name: "Uma vez" });

    const first = await store.register({
      claim: made.claim,
      address: "https://uma-vez.example.test",
    });
    expect(first.server.address).toBe("https://uma-vez.example.test");

    await expect(
      store.register({
        claim: made.claim,
        address: "https://outra-vez.example.test",
      }),
    ).rejects.toBeInstanceOf(ClaimGoneError);
  });

  test("two simultaneous registrations make one server, and the other is refused", async () => {
    clock = new Date("2026-11-21T18:00:00.000Z");
    const made = await store.createClaim(owner, { name: "Corrida" });

    const results = await Promise.allSettled([
      store.register({
        claim: made.claim,
        address: "https://corrida.example.test",
      }),
      store.register({
        claim: made.claim,
        address: "https://corrida-2.example.test",
      }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    const rows = await database
      .select({ id: accountServers.id })
      .from(accountServers)
      .where(eq(accountServers.ownerUserId, owner));
    const named = rows.length;
    expect(named).toBeGreaterThanOrEqual(1);
  });

  test("expired is refused, and says the same thing as a spent one", async () => {
    clock = new Date("2026-11-21T18:00:00.000Z");
    const made = await store.createClaim(owner, { name: "Vencido" });
    moveClock(CLAIM_TTL_MS + 1_000);

    let expired: unknown;
    try {
      await store.register({
        claim: made.claim,
        address: "https://vencido.example.test",
      });
    } catch (error) {
      expired = error;
    }
    expect(expired).toBeInstanceOf(ClaimGoneError);

    let spent: unknown;
    clock = new Date("2026-11-21T18:00:00.000Z");
    const live = await store.createClaim(owner, { name: "Gasto" });
    await store.register({
      claim: live.claim,
      address: "https://gasto.example.test",
    });
    try {
      await store.register({
        claim: live.claim,
        address: "https://gasto-2.example.test",
      });
    } catch (error) {
      spent = error;
    }
    // One sentence for both, so the answer never says which it was.
    expect((expired as Error).message).toBe((spent as Error).message);
  });

  /**
   * #478: ten claims asked for AT THE SAME INSTANT.
   *
   * The count and the insert were two separate statements, so two requests that arrived together
   * both read four open and both inserted. With the ceiling now taken under a lock per person, at
   * most five of them may succeed, whatever the order.
   */
  test("ten simultaneous claims leave no more than five open", async () => {
    clock = new Date("2026-11-21T18:00:00.000Z");
    const fresh = `limit-parallel-${randomUUID().slice(0, 8)}`;
    await database.insert(users).values({
      id: fresh,
      email: `${fresh}@example.test`,
      name: "Paralelo",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    try {
      const answers = await Promise.allSettled(
        Array.from({ length: 10 }, (_, i) =>
          store.createClaim(fresh, { name: `Servidor ${i}` }),
        ),
      );
      const made = answers.filter((answer) => answer.status === "fulfilled");
      const refused = answers.filter(
        (answer) =>
          answer.status === "rejected" &&
          answer.reason instanceof ClaimLimitError,
      );
      expect(made.length).toBe(MAX_OPEN_CLAIMS);
      expect(refused.length).toBe(10 - MAX_OPEN_CLAIMS);
      const open = await database
        .select({ id: serverClaims.id })
        .from(serverClaims)
        .where(eq(serverClaims.ownerUserId, fresh));
      expect(open).toHaveLength(MAX_OPEN_CLAIMS);
    } finally {
      await database
        .delete(serverClaims)
        .where(eq(serverClaims.ownerUserId, fresh));
      await database.delete(users).where(eq(users.id, fresh));
    }
  });

  test("an expired claim stays for its retention and then goes (#478)", async () => {
    const start = new Date("2026-11-21T18:00:00.000Z").getTime();
    const day = 24 * 60 * 60_000;
    const count = async () =>
      (
        await database
          .select({ id: serverClaims.id })
          .from(serverClaims)
          .where(eq(serverClaims.ownerUserId, owner))
      ).length;
    clock = new Date(start);
    await store.createClaim(owner, { name: "Primeiro" });
    // Expired for hours, and still inside the retention.
    clock = new Date(start + day / 2);
    await store.createClaim(owner, { name: "Segundo" });
    expect(await count()).toBe(2);
    // The first is past its retention now; the second is not.
    clock = new Date(start + day + day / 4);
    await store.createClaim(owner, { name: "Terceiro" });
    expect(await count()).toBe(2);
  });

  test("an account may keep five claims open, and the sixth is refused", async () => {
    clock = new Date("2026-11-21T18:00:00.000Z");
    const fresh = `limit-owner-${randomUUID().slice(0, 8)}`;
    await database.insert(users).values({
      id: fresh,
      email: `${fresh}@example.test`,
      name: "Limite",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    try {
      for (let i = 0; i < MAX_OPEN_CLAIMS; i += 1)
        await store.createClaim(fresh, { name: `Servidor ${i}` });
      await expect(
        store.createClaim(fresh, { name: "Um a mais" }),
      ).rejects.toBeInstanceOf(ClaimLimitError);
    } finally {
      await database
        .delete(serverClaims)
        .where(eq(serverClaims.ownerUserId, fresh));
      await database.delete(users).where(eq(users.id, fresh));
    }
  });
});

describe("the state the screen polls", () => {
  test("waiting, then registered with the server, then expired", async () => {
    clock = new Date("2026-11-21T18:00:00.000Z");
    const made = await store.createClaim(owner, { name: "Tela" });

    const waiting = await store.claimState(owner, made.claim);
    expect(waiting?.state).toBe("waiting");

    await store.register({
      claim: made.claim,
      address: "https://tela.example.test",
    });
    const registered = await store.claimState(owner, made.claim);
    expect(registered?.state).toBe("registered");
    expect(
      registered?.state === "registered" ? registered.server.address : "",
    ).toBe("https://tela.example.test");

    const stale = await store.createClaim(owner, { name: "Vai vencer" });
    moveClock(CLAIM_TTL_MS + 1_000);
    const expired = await store.claimState(owner, stale.claim);
    expect(expired?.state).toBe("expired");
    expect(expired?.secondsLeft).toBe(0);
  });

  test("another person's claim is not found, which is the 404 the route gives", async () => {
    clock = new Date("2026-11-21T18:00:00.000Z");
    const made = await store.createClaim(owner, { name: "Minha" });
    expect(await store.claimState(other, made.claim)).toBeNull();
  });
});

describe("the server's own token", () => {
  test("is returned once, kept as a hash, and only it moves the heartbeat", async () => {
    clock = new Date("2026-11-21T18:00:00.000Z");
    const made = await store.createClaim(owner, { name: "Coração" });
    const registered = await store.register({
      claim: made.claim,
      address: "https://coracao.example.test",
    });
    expect(registered.token.startsWith("st_")).toBe(true);

    const [row] = await database
      .select()
      .from(accountServers)
      .where(eq(accountServers.id, registered.server.id));
    expect(row?.tokenHash).not.toContain(registered.token);

    moveClock(60_000);
    expect(
      await store.heartbeat(registered.server.id, registered.token),
    ).not.toBeNull();
    // A wrong token changes nothing.
    expect(await store.heartbeat(registered.server.id, "st_wrong")).toBeNull();
  });

  test("online follows the last contact, and the list is newest first", async () => {
    clock = new Date("2026-11-21T18:00:00.000Z");
    const a = await store.register({
      claim: (await store.createClaim(owner, { name: "A" })).claim,
      address: "https://a-online.example.test",
    });
    moveClock(ONLINE_WINDOW_MS + 60_000);
    const b = await store.register({
      claim: (await store.createClaim(owner, { name: "B" })).claim,
      address: "https://b-online.example.test",
    });
    const listed = await store.list(owner);
    const online = listed.filter((server) => server.online);
    expect(online.map((server) => server.address)).toContain(b.server.address);
    expect(online.map((server) => server.address)).not.toContain(
      a.server.address,
    );
    expect(listed[0]?.address).toBe(b.server.address);
  });
});

describe("the address", () => {
  test("is normalised, and https is required except on this machine", () => {
    expect(normaliseAddress("turno.example.test/")).toBe(
      "https://turno.example.test",
    );
    expect(normaliseAddress("http://127.0.0.1:8794")).toBe(
      "http://127.0.0.1:8794",
    );
    expect(() => normaliseAddress("http://turno.example.test")).toThrow(
      ServerAddressError,
    );
    expect(() => normaliseAddress("")).toThrow(ServerAddressError);
    expect(() => normaliseAddress("not a url")).toThrow(ServerAddressError);
  });
});
