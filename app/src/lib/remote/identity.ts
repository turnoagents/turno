/**
 * What makes this phone *this* phone: a durable id and a key the page cannot export.
 *
 * The contract (Nexus, §2.4) puts the identity on the phone, not on the pairing code: a random
 * `phoneDeviceId` made once, and a P-256 key pair whose private half never leaves the browser. A new
 * pairing with a new key is another device, and the computer revokes the old one — which is why the
 * id alone proves nothing and the key is what the Mac binds to the person.
 *
 * Both live in IndexedDB, not localStorage: the key is a `CryptoKey`, which localStorage cannot hold,
 * and an installed PWA's storage is what survives the app being suspended. The store is an interface
 * so tests can drive it without a database.
 */

import { type Bytes, utf8 } from "./bytes";

export type Identity = {
  /** `randomUUID()`, made on first run. */
  deviceId: string;
  /** ECDSA P-256, `privateKey.extractable === false`. */
  privateKey: CryptoKey;
  /** The public half, as a JWK: what `auth` sends so the Mac can bind the device. */
  publicKey: JsonWebKey;
};

/** Where the identity is kept: IndexedDB in the app, a map in tests. */
export type IdentityStore = {
  read(): Promise<Identity | undefined>;
  write(identity: Identity): Promise<void>;
  clear(): Promise<void>;
};

export const REMOTE_DATABASE = "turno-remote";
/**
 * The database version, shared with `trust.ts`.
 *
 * Both stores live in `turno-remote`; opening it with a lower version than the one already on the
 * device throws `VersionError`, and the phone would never boot on a second visit. The first draft
 * opened the identity at 1 and the trust store at 3, which is exactly that bug.
 */
export const REMOTE_DATABASE_VERSION = 3;
const DATABASE = REMOTE_DATABASE;
const VERSION = REMOTE_DATABASE_VERSION;
const STORE = "identity";
const RECORD = "device";

/** The IndexedDB store. Opened lazily, because the first call is the first time it is needed. */
export function indexedDbStore(): IdentityStore {
  let opening: Promise<IDBDatabase> | undefined;
  const database = () => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DATABASE, VERSION);
      request.onupgradeneeded = () => {
        for (const name of [STORE, "computers"])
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
    read: () =>
      run<Identity | undefined>("readonly", (store) => store.get(RECORD)),
    write: async (identity) => {
      await run("readwrite", (store) => store.put(identity, RECORD));
    },
    clear: async () => {
      await run("readwrite", (store) => store.delete(RECORD));
    },
  };
}

/** The store tests use, with no database and no persistence. */
export function memoryStore(seed?: Identity): IdentityStore {
  let held = seed;
  return {
    read: async () => held,
    write: async (identity) => {
      held = identity;
    },
    clear: async () => {
      held = undefined;
    },
  };
}

/**
 * The identity, made on first use.
 *
 * `extractable: false` is the point: the private key cannot be read out of the page, not by a script
 * that reaches IndexedDB and not by us. Only signatures come out of it.
 */
export async function loadIdentity(store: IdentityStore): Promise<Identity> {
  const held = await store.read();
  if (held) return held;
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const identity: Identity = {
    deviceId: crypto.randomUUID(),
    privateKey: pair.privateKey,
    publicKey: await crypto.subtle.exportKey("jwk", pair.publicKey),
  };
  await store.write(identity);
  return identity;
}

/** Signs handshake bytes with the phone's key. ECDSA P-256 over SHA-256, as the contract says. */
export function signWith(
  identity: Identity,
  bytes: Bytes,
): Promise<ArrayBuffer> {
  return crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    identity.privateKey,
    bytes,
  );
}

/**
 * RFC 7638 thumbprint: SHA-256 of the canonical public JWK, full hex.
 *
 * This is the value the computer stores and compares, so it must not be shortened here. A screen
 * that wants a short label can take the first characters of this value.
 */
export async function keyThumbprint(publicKey: JsonWebKey): Promise<string> {
  const canonical = JSON.stringify({
    crv: publicKey.crv,
    kty: publicKey.kty,
    x: publicKey.x,
    y: publicKey.y,
  });
  const digest = await crypto.subtle.digest("SHA-256", utf8(canonical));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** The key's short form for a screen: the first 8 hex characters of its RFC 7638 thumbprint. */
export async function thumbprintOf(publicKey: JsonWebKey): Promise<string> {
  return (await keyThumbprint(publicKey)).slice(0, 8);
}
