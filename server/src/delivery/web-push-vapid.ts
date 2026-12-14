import { and, eq, isNull } from "drizzle-orm";
import * as webpush from "web-push";
import {
  type CredentialSecretReader,
  decryptSecret,
  encryptSecret,
} from "../credentials";
import type { Database } from "../db/client";
import { credentials } from "../db/schema/core";

const PROVIDER = "web-push";
const KEY_ID = "vapid";

export type WebPushVapid = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

async function liveVapid(database: Database) {
  const [row] = await database
    .select({
      id: credentials.id,
      encryptedValue: credentials.encryptedValue,
      metadata: credentials.metadata,
    })
    .from(credentials)
    .where(
      and(
        eq(credentials.kind, "connector"),
        eq(credentials.provider, PROVIDER),
        eq(credentials.keyId, KEY_ID),
        isNull(credentials.revokedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * The deployment's VAPID key pair, generated on the first start and kept in the credentials vault.
 *
 * The private key is encrypted with the same envelope as every other credential; the public key is
 * not a secret and rides in `metadata` so the browser route can answer without decrypting anything.
 * A second replica racing the first cannot make a second pair: the vault's live-key index allows one,
 * and the loser reads the winner's row.
 */
export async function ensureWebPushVapid(input: {
  database: Database;
  reader: CredentialSecretReader;
  encryptionKey: string;
  subject: string;
  generate?: () => { publicKey: string; privateKey: string };
}): Promise<WebPushVapid | null> {
  const existing = await liveVapid(input.database);
  if (existing) {
    const publicKey = existing.metadata.publicKey;
    if (typeof publicKey !== "string" || !publicKey)
      throw new Error("The stored Web Push public key is invalid.");
    const secret = await input.reader.readSecret(existing.id);
    if (!secret || secret.revokedAt)
      throw new Error("The stored Web Push private key is unavailable.");
    return {
      publicKey,
      privateKey: await decryptSecret(
        input.encryptionKey,
        secret.encryptedValue,
      ),
      subject: input.subject,
    };
  }
  const generated = (input.generate ?? webpush.generateVAPIDKeys)();
  await input.database
    .insert(credentials)
    .values({
      kind: "connector",
      provider: PROVIDER,
      keyId: KEY_ID,
      metadata: { publicKey: generated.publicKey },
      encryptedValue: await encryptSecret(
        input.encryptionKey,
        generated.privateKey,
      ),
    })
    .onConflictDoNothing({
      target: [credentials.kind, credentials.provider, credentials.keyId],
      where: isNull(credentials.revokedAt),
    });
  const stored = await liveVapid(input.database);
  if (!stored) throw new Error("The Web Push keys could not be stored.");
  const publicKey = stored.metadata.publicKey;
  if (typeof publicKey !== "string" || !publicKey)
    throw new Error("The stored Web Push public key is invalid.");
  const secret = await input.reader.readSecret(stored.id);
  if (!secret || secret.revokedAt)
    throw new Error("The stored Web Push private key is unavailable.");
  return {
    publicKey,
    privateKey: await decryptSecret(input.encryptionKey, secret.encryptedValue),
    subject: input.subject,
  };
}
