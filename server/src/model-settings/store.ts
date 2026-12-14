import { eq } from "drizzle-orm";
import {
  type CredentialSecretReader,
  type CredentialStore,
  decryptSecret,
  encryptSecret,
} from "../credentials";
import type { Database } from "../db/client";
import { userModelSettings } from "../db/schema";
import type { PersonalProvider } from "./providers";

export type PersonalModelSetting = {
  provider: PersonalProvider;
  model: string;
  updatedAt: Date;
};

export type ModelSettingsStore = ReturnType<typeof createModelSettingsStore>;

const keyIdFor = (userId: string) => `user:${userId}`;

/**
 * One person's model and key, against the installation as the fallback.
 *
 * The row says which provider and model; the key is in the credential vault under a key id derived
 * from the person, so the two can never point at different owners. Nothing here returns a key to a
 * caller except {@link keyFor}, which is the run path.
 */
export function createModelSettingsStore(options: {
  database: Database;
  credentials: Pick<
    CredentialStore,
    "create" | "updateSecret" | "revoke" | "findLiveByKey"
  > &
    CredentialSecretReader;
  encryptionKey: string;
}) {
  const { database, credentials, encryptionKey } = options;

  async function liveKey(userId: string, provider: PersonalProvider) {
    return credentials.findLiveByKey({
      kind: "model",
      provider,
      keyId: keyIdFor(userId),
    });
  }

  async function readSetting(
    userId: string,
  ): Promise<PersonalModelSetting | null> {
    const [row] = await database
      .select({
        provider: userModelSettings.provider,
        model: userModelSettings.model,
        updatedAt: userModelSettings.updatedAt,
      })
      .from(userModelSettings)
      .where(eq(userModelSettings.userId, userId))
      .limit(1);
    if (!row) return null;
    if (row.provider !== "openai" && row.provider !== "anthropic") return null;
    return {
      provider: row.provider,
      model: row.model,
      updatedAt: row.updatedAt,
    };
  }

  return {
    read: readSetting,

    async hasKey(userId: string, provider: PersonalProvider): Promise<boolean> {
      return (await liveKey(userId, provider)) !== null;
    },

    /** The person's own key, decrypted, only for the run path. Null means "use the installation". */
    async keyFor(userId: string): Promise<string | null> {
      const setting = await readSetting(userId);
      if (!setting) return null;
      const live = await liveKey(userId, setting.provider);
      if (!live) return null;
      const secret = await credentials.readSecret(live.id);
      if (!secret || secret.revokedAt) return null;
      return decryptSecret(encryptionKey, secret.encryptedValue);
    },

    /**
     * Save the choice, and the key when one was given. A new provider needs a key: reusing the old
     * provider's credential would send one vendor's key to another.
     */
    async save(
      userId: string,
      input: { provider: PersonalProvider; model: string; apiKey?: string },
    ): Promise<PersonalModelSetting> {
      const current = await readSetting(userId);
      const providerChanged =
        current !== null && current.provider !== input.provider;
      const existing = await liveKey(userId, input.provider);
      if (!input.apiKey && (!existing || providerChanged))
        throw new Error("api_key_required");

      if (providerChanged && current) {
        const previous = await liveKey(userId, current.provider);
        if (previous) await credentials.revoke(previous.id);
      }

      if (input.apiKey) {
        const encryptedValue = await encryptSecret(encryptionKey, input.apiKey);
        const live = await liveKey(userId, input.provider);
        if (live) await credentials.updateSecret(live.id, encryptedValue);
        else
          await credentials.create({
            kind: "model",
            provider: input.provider,
            keyId: keyIdFor(userId),
            metadata: { scope: "user", ownerUserId: userId },
            encryptedValue,
          });
      }

      const [row] = await database
        .insert(userModelSettings)
        .values({
          userId,
          provider: input.provider,
          model: input.model,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: userModelSettings.userId,
          set: {
            provider: input.provider,
            model: input.model,
            updatedAt: new Date(),
          },
        })
        .returning({
          provider: userModelSettings.provider,
          model: userModelSettings.model,
          updatedAt: userModelSettings.updatedAt,
        });
      if (!row) throw new Error("The model setting could not be saved.");
      return row as PersonalModelSetting;
    },

    /** Forget the choice and withdraw the key. The installation's model applies again. */
    async clear(userId: string): Promise<void> {
      const setting = await readSetting(userId);
      if (setting) {
        const live = await liveKey(userId, setting.provider);
        if (live) await credentials.revoke(live.id);
      }
      await database
        .delete(userModelSettings)
        .where(eq(userModelSettings.userId, userId));
    },

    /** Whether a live personal credential exists for a provider, for the status row. */
    async credentialStatus(
      userId: string,
      provider: PersonalProvider,
    ): Promise<"configured" | "missing"> {
      return (await liveKey(userId, provider)) ? "configured" : "missing";
    },
  };
}
