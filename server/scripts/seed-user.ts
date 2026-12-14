import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { createAuth } from "../src/auth";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import {
  accounts,
  channelMemberships,
  channels,
  users,
} from "../src/db/schema";

/**
 * Make one email-and-password account for a deployment whose people sign in without an identity
 * provider. Sign-up stays closed in the server; this is the only way an account comes to exist.
 *
 * THE ROWS ARE WRITTEN DIRECTLY. Better Auth's `createUser` runs its validation hook, which needs
 * an endpoint context this offline script does not have. The role is not written here either: the
 * server promotes `INITIAL_ADMIN_EMAILS` on the first sign-in, which is the path a real person's
 * account takes. The password uses Better Auth's own hasher, read from the same instance the server
 * builds, so sign-in verifies it.
 *
 * The password comes from `OPENBOT_SEED_PASSWORD`, never from an argument and never printed. This
 * script says which address it made, never the secret that lets somebody in.
 *
 * Usage:
 *   OPENBOT_PASSWORD_AUTH=true ... OPENBOT_SEED_PASSWORD=... \
 *     bun scripts/seed-user.ts
 */
const password = process.env.OPENBOT_SEED_PASSWORD;
if (!password || password.length < 8)
  throw new Error(
    "Set OPENBOT_SEED_PASSWORD to at least 8 characters. It is read from the environment and never printed.",
  );

/*
 * ONE OR MANY. The e2e runner gives every test file its own account (#543), so it names the whole
 * list in `OPENBOT_SEED_EMAILS`; a deployment still uses the singular variable. Both share the
 * password above, and each address gets its own hash.
 */
const emails = [
  ...new Set(
    (process.env.OPENBOT_SEED_EMAILS ?? process.env.OPENBOT_SEED_EMAIL)
      ?.split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean) ?? ["admin@empresa.local"],
  ),
];
/*
 * A name per address, for the runner that gives every file its own account (#543): people with
 * the same name would be indistinguishable in a picker. The singular name still covers a
 * deployment's one account.
 */
const names = (process.env.OPENBOT_SEED_NAMES ?? "")
  .split(",")
  .map((value) => value.trim());
const defaultName = process.env.OPENBOT_SEED_NAME?.trim() || "Admin";

const config = loadConfig();
if (!config.auth?.password)
  throw new Error(
    "This deployment does not have password sign-in. Start it with OPENBOT_PASSWORD_AUTH=true, BETTER_AUTH_SECRET, BETTER_AUTH_URL and INITIAL_ADMIN_EMAILS.",
  );

const database = createDatabase(config.databaseUrl, { max: 1 });
const auth = createAuth(config, database);
const context = await auth.$context;

/*
 * The package channel exists only after the server's first boot. When the seed is run after that,
 * put every seeded person in it; when it is not there yet, the Bot is still reachable in a direct
 * conversation. Re-running the seed is safe.
 */
const channelId = process.env.OPENBOT_SEED_CHANNEL_ID?.trim();
const [channel] = channelId
  ? await database
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.id, channelId))
      .limit(1)
  : [];

for (const [index, email] of emails.entries()) {
  const name = names[index] || defaultName;
  const hash = await context.password.hash(password);
  /*
   * THE PERSON AND THEIR PASSWORD ARE WRITTEN TOGETHER OR NOT AT ALL (#491 B-04). A machine stopped
   * between the two inserts left a user with no credential: the e-mail was taken and no password
   * opened it. In one transaction a cut leaves nothing, and the next boot seeds again.
   */
  const user = await database.transaction(async (tx) => {
    const [written] = await tx
      .insert(users)
      .values({
        id: randomUUID(),
        email,
        name,
        emailVerified: true,
        // A demo account lands in the product, not in the first-run wizard.
        onboardingCompletedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: users.email,
        /*
         * A restored Docker account (#654) keeps the name and onboarding it already had: the seed
         * only adds the password. A blank name still gets the seed's.
         */
        set: {
          name: sql`coalesce(nullif(${users.name}, ''), excluded.name)`,
          emailVerified: true,
          onboardingCompletedAt: sql`coalesce(${users.onboardingCompletedAt}, excluded.onboarding_completed_at)`,
          updatedAt: new Date(),
        },
      })
      .returning({ id: users.id });

    if (!written) throw new Error("The account row could not be written.");

    await tx
      .insert(accounts)
      .values({
        id: randomUUID(),
        accountId: written.id,
        providerId: "credential",
        issuer: "local:credential",
        userId: written.id,
        password: hash,
      })
      .onConflictDoUpdate({
        target: [accounts.providerId, accounts.accountId],
        set: {
          password: hash,
          updatedAt: new Date(),
        },
      });
    return written;
  });

  if (channel)
    await database
      .insert(channelMemberships)
      .values({ channelId: channel.id, userId: user.id })
      .onConflictDoNothing();

  console.log(
    JSON.stringify({
      type: "seed-user-upserted",
      email,
      userId: user.id,
      channel: channel?.id ?? null,
    }),
  );
}
await database.$client.close();
