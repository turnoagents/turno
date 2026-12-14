/**
 * Trust on first use, for the computer's key.
 *
 * The CEO removed the code and the four words (27/11): a person signs in on the phone and the
 * computer approves the device once. That leaves one question the code used to answer — *is this
 * really my computer?* — and this file is the answer.
 *
 * The account lists the person's computers with each one's public key. The phone keeps the key it
 * saw the first time and compares afterwards: the same key is the same computer, and a different one
 * is refused with a warning, even if the central says otherwise. The central can add a computer to
 * the list; it cannot make the phone accept a key it did not see before.
 *
 * What this is not: a replacement for the approval. The key says *which computer*; the approval on
 * the computer says *which phone may use it*. Both are needed, and neither is on the central.
 */
import {
  type Identity,
  REMOTE_DATABASE,
  REMOTE_DATABASE_VERSION,
} from "./identity";

/** A computer as the account lists it. */
export type Computer = {
  computerId: string;
  name?: string;
  /** The public key the computer registered, as a JWK or an SPKI base64. */
  publicKey: string;
};

/** What the phone remembers about a computer it has met. */
export type TrustedComputer = {
  computerId: string;
  publicKey: string;
  /** Epoch milliseconds, for the log and the support. */
  firstSeen: number;
};

export type TrustStore = {
  read(computerId: string): Promise<TrustedComputer | undefined>;
  write(trusted: TrustedComputer): Promise<void>;
  forget(computerId: string): Promise<void>;
};

const DATABASE = REMOTE_DATABASE;
const STORE = "computers";

/** IndexedDB, in the same database as the identity, at the same version. */
export function indexedDbTrustStore(): TrustStore {
  let opening: Promise<IDBDatabase> | undefined;
  const database = () => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DATABASE, REMOTE_DATABASE_VERSION);
      request.onupgradeneeded = () => {
        for (const name of ["identity", "computers"])
          if (!request.result.objectStoreNames.contains(name))
            request.result.createObjectStore(name);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("no database"));
    });
    return opening;
  };
  const run = async <T>(
    mode: IDBTransactionMode,
    work: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> => {
    const db = await database();
    return new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = work(transaction.objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("no answer"));
    });
  };
  return {
    read: (computerId) =>
      run<TrustedComputer | undefined>("readonly", (store) =>
        store.get(computerId),
      ),
    write: async (trusted) => {
      await run("readwrite", (store) => store.put(trusted, trusted.computerId));
    },
    forget: async (computerId) => {
      await run("readwrite", (store) => store.delete(computerId));
    },
  };
}

/** The store tests use. */
export function memoryTrustStore(seed?: TrustedComputer[]): TrustStore {
  const held = new Map((seed ?? []).map((entry) => [entry.computerId, entry]));
  return {
    read: async (computerId) => held.get(computerId),
    write: async (trusted) => {
      held.set(trusted.computerId, trusted);
    },
    forget: async (computerId) => {
      held.delete(computerId);
    },
  };
}

export type TrustVerdict =
  | { ok: true; trusted: TrustedComputer; firstUse: boolean }
  | { ok: false; reason: "identity-changed"; known?: TrustedComputer };

/**
 * Whether this computer may be used, and whether it is the first time.
 *
 * The comparison is on the key exactly as the account published it. A computer that changed its key
 * is refused, and the screen says so: reinstalling a computer is the ordinary reason for a new key,
 * and it is also what a substitution looks like. Only a person can tell those apart, so the phone
 * asks instead of deciding.
 */
export async function trustComputer(
  store: TrustStore,
  computer: Computer,
  now = Date.now(),
): Promise<TrustVerdict> {
  const known = await store.read(computer.computerId);
  if (known && known.publicKey !== computer.publicKey)
    return { ok: false, reason: "identity-changed", known };
  if (known) return { ok: true, trusted: known, firstUse: false };
  const trusted: TrustedComputer = {
    computerId: computer.computerId,
    publicKey: computer.publicKey,
    firstSeen: now,
  };
  await store.write(trusted);
  return { ok: true, trusted, firstUse: true };
}

/** The key of the phone, for the computer to remember: the same non-extractable P-256. */
export function phoneKeyOf(identity: Identity): JsonWebKey {
  return identity.publicKey;
}
