import { afterAll, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Config } from "../src/config";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents as agentsTable,
  channels as channelsTable,
  deploymentPackages,
} from "../src/db/schema";
import {
  loadTenantPackage,
  synchronizeTenantPackage,
} from "../src/tenant-package";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #16 B1: a clean installation starts with the personal package.
 *
 * What a person sees on the first screen comes from whichever package the deployment runs, and a
 * deployment that names none gets the bundled fallback. That fallback used to be
 * `examples/fintech`, so a fresh install opened on "General Assistant / Everyday Work" — an
 * English Bot from a customer package nobody chose — instead of the one assistant the person is
 * meant to meet.
 *
 * Two things have to hold, and either alone leaves the wrong Bot on screen:
 *   1. the fallback names the personal package, and
 *   2. seeding that package writes "Turno", the brand's name, into the rows a person reads.
 *
 * The seed tests need a database, so they run only where `TEST_DATABASE_URL` points at one; the
 * fallback tests run anywhere.
 */

/** The name and title a person reads for the starter, from a package on disk. */
async function starter(directory: string) {
  const { agents } = await loadTenantPackage(directory);
  const first = agents[0];
  return { name: first.name, title: first.title, id: first.id };
}

/** The environment every config needs to load at all. */
function environment(): Record<string, string> {
  return {
    DATABASE_URL: "postgres://openbot:openbot@localhost:5432/openbot",
    KEY_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    INTELLIGENCE_API_URL: "http://localhost:7100",
    INTELLIGENCE_GATEWAY_WS_URL: "ws://localhost:7103",
    INTELLIGENCE_API_KEY: "tenant-api-key",
    OPENBOT_SINGLE_USER: "true",
  };
}

/** Loads the config as an installation that named no package would. */
function configWithNoPackageNamed(): Config {
  const env: Record<string, string> = { ...environment() };
  delete env.TENANT_PACKAGE_DIR;
  return loadConfig(env as NodeJS.ProcessEnv);
}

const personal = fileURLToPath(
  new URL("../../examples/personal", import.meta.url),
);
const fintech = fileURLToPath(
  new URL("../../examples/fintech", import.meta.url),
);

test("a clean installation falls back to the personal package, not the fintech example", () => {
  const config = configWithNoPackageNamed();

  expect(config.tenantPackageDirectory).toBe("../examples/personal");
  // Named, so the failure says what went wrong rather than just showing a path in a diff.
  expect(config.tenantPackageDirectory).not.toBe("../examples/fintech");
});

test("the fallback package resolves, and its first Bot is the personal assistant", async () => {
  const { tenantPackageDirectory } = configWithNoPackageNamed();
  // The config resolves from `server/`, which is where the server process runs.
  const directory = fileURLToPath(
    new URL(`../../server/${tenantPackageDirectory}`, import.meta.url),
  );

  const first = await starter(directory);

  expect(first.id).toBe("personal-assistant");
  // The words a person reads on the first screen. The package opens in pt-BR, so the description
  // is Portuguese; the name comes from the installation's brand.
  expect(first.name).toBe("Turno");
  expect(first.title).toBe("Roda no próprio Turno");
});

test("nothing from the fintech example is visible in a clean installation", async () => {
  const { agents, channels } = await loadTenantPackage(personal);
  const theirs = (await loadTenantPackage(fintech)).agents.map(
    (agent) => agent.id,
  );

  // One Bot to start with, and it is not one of theirs.
  expect(agents.map((agent) => agent.id)).toEqual(["personal-assistant"]);
  for (const agent of agents) expect(theirs).not.toContain(agent.id);
  expect(channels.map((channel) => channel.id)).toEqual(["personal-assistant"]);

  // The two names a fintech installation showed, and the words under them, are nowhere.
  const words = JSON.stringify({ agents, channels });
  expect(words).not.toContain("General Assistant");
  expect(words).not.toContain("Everyday Work");
});

test("a deployment that names a package keeps it", () => {
  const env = {
    ...environment(),
    TENANT_PACKAGE_DIR: "../examples/empresa",
  };
  const config = loadConfig(env as NodeJS.ProcessEnv);

  // The fallback decides only for a deployment that named nothing. Existing installations are
  // untouched by this change, which is why the issue asked for the fallback and not a migration.
  expect(config.tenantPackageDirectory).toBe("../examples/empresa");
});

/* ---------------------------------------------------------------------------------------------
 * The seed, against a real database. Skipped where none is configured, and the fallback tests
 * above still run, so the file never passes quietly on the half that needs Postgres.
 * ------------------------------------------------------------------------------------------- */

const hasDatabase = Boolean(process.env.TEST_DATABASE_URL?.trim());
const database = hasDatabase
  ? createDatabase(testDatabaseUrl(), TEST_POOL)
  : null;
const createdIds: string[] = [];

/**
 * THE PERSONAL PACKAGE'S ROWS, REMOVED — BEFORE AND AFTER.
 *
 * This file measures a CLEAN installation, and the suite shares one `TEST_DATABASE_URL` (#145). Two
 * things followed from that: a database already carrying the package made the test refuse (rightly —
 * the seed is first-boot-only), and the seed this test wrote made the next file collide
 * (`tenant-package` seeds the same `personal-assistant` channel under a tenant of its own, and a
 * channel owned by another package is refused). Depending on file order, one of the two failed.
 *
 * So the state this test needs is the state it leaves: the personal package's own rows gone. It
 * names them from the package on disk rather than guessing, deletes children before parents (the
 * foreign keys cascade from a channel and an agent, and SET NULL from a package), and runs both
 * before the seed and after it, so a previous run that died halfway cannot poison this one either.
 */
async function clearPersonalPackage(): Promise<void> {
  if (!database) return;
  const { tenantPackageDirectory } = configWithNoPackageNamed();
  const directory = fileURLToPath(
    new URL(`../../server/${tenantPackageDirectory}`, import.meta.url),
  );
  const tenantPackage = await loadTenantPackage(directory);
  const packageRows = await database
    .select({ id: deploymentPackages.id })
    .from(deploymentPackages)
    .where(eq(deploymentPackages.tenantId, tenantPackage.tenantId));
  const packageIds = packageRows.map(({ id }) => id);
  if (packageIds.length > 0) {
    await database
      .delete(channelsTable)
      .where(inArray(channelsTable.packageId, packageIds));
    await database
      .delete(agentsTable)
      .where(inArray(agentsTable.packageId, packageIds));
  }
  /*
   * By the ids the package itself declares, but ONLY where no other package owns them: a
   * half-finished run can leave the row detached from its package (`package_id` SET NULL), and that
   * is exactly the channel that collided. A row another file seeded for its own test keeps its
   * package and is left alone, because this file does not own it.
   */
  await database.delete(channelsTable).where(
    and(
      inArray(
        channelsTable.id,
        tenantPackage.channels.map(({ id }) => id),
      ),
      isNull(channelsTable.packageId),
    ),
  );
  await database.delete(agentsTable).where(
    and(
      inArray(
        agentsTable.id,
        tenantPackage.agents.map(({ id }) => id),
      ),
      isNull(agentsTable.packageId),
    ),
  );
  if (packageIds.length > 0) {
    await database
      .delete(deploymentPackages)
      .where(inArray(deploymentPackages.id, packageIds));
  }
}

afterAll(async () => {
  if (!database) return;
  for (const id of createdIds) {
    await database.delete(agentsTable).where(eq(agentsTable.id, id));
  }
});

// Registered after the cleanup above: `createDatabase` made this pool for this file, so it ends it.
afterAll(async () => {
  if (database) await database.$client.close();
});

test.skipIf(!hasDatabase)(
  "seeding a clean installation writes the personal assistant, not the fintech Bots",
  async () => {
    /*
     * A CLEAN installation, which means a database this package has never been seeded into. The
     * seed is deliberately first-time-only: a row that already exists is a Bot somebody may have
     * renamed, and rewriting it would undo their work.
     *
     * The suite shares one database, so "clean" is this file's job rather than its precondition:
     * whatever a previous file (or a previous run) left of this package is removed first, and the
     * seed is removed again in `finally` so the next file starts as this one did (#145). The check
     * below still refuses anything the cleanup could not account for — a row belonging to this
     * tenant that is not one of the package's own would mean the database is not the shape this
     * test assumes, and passing on it would be a false green.
     */
    await clearPersonalPackage();
    try {
      const existing = await database!
        .select({ id: deploymentPackages.id })
        .from(deploymentPackages)
        .where(eq(deploymentPackages.tenantId, "openbot"));
      if (existing.length > 0) {
        throw new Error(
          "TEST_DATABASE_URL still holds a deployment_packages row for this tenant after the " +
            "package's own rows were cleared, so it is not a clean installation.",
        );
      }

      const { tenantPackageDirectory } = configWithNoPackageNamed();
      const directory = fileURLToPath(
        new URL(`../../server/${tenantPackageDirectory}`, import.meta.url),
      );
      const tenantPackage = await loadTenantPackage(directory);

      await synchronizeTenantPackage(database!, tenantPackage);
      for (const agent of tenantPackage.agents) createdIds.push(agent.id);

      const rows = await database!
        .select({ id: agentsTable.id, name: agentsTable.name })
        .from(agentsTable);

      const names = rows.map((row) => row.name);
      expect(names).toContain("Turno");
      expect(names).not.toContain("General Assistant");
      // The row the router and the conversation list read is the one named after the brand.
      const starterRow = rows.find((row) => row.id === "personal-assistant");
      expect(starterRow?.name).toBe("Turno");
      const [starterProfile] = await database!
        .select({ guide: agentProfiles.guide })
        .from(agentProfiles)
        .where(eq(agentProfiles.agentId, "personal-assistant"));
      expect(starterProfile?.guide).toBe(true);
    } finally {
      await clearPersonalPackage();
    }
  },
  60_000,
);
