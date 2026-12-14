import { Database } from "bun:sqlite";

/**
 * The account's computers and their public keys (#302).
 *
 * The computer registers the key it owns; the phone reads the list and pins the key on first
 * contact (TOFU). The central never sees a private key, a pairing code or an approval: the pending
 * device and the "Allow" live in the computer's own backend, inside the DataChannel.
 */
export type ComputerRecord = {
  computerId: string;
  accountId: string;
  name: string;
  publicKeyJwk: Record<string, unknown>;
  registeredAt: string;
  updatedAt: string;
};

export type ComputerStore = {
  upsert(input: {
    accountId: string;
    computerId: string;
    name: string;
    publicKeyJwk: Record<string, unknown>;
    now?: number;
  }): ComputerRecord;
  list(accountId: string): ComputerRecord[];
  /** Removes the computer from the account's list; false when there was nothing to remove. */
  remove(accountId: string, computerId: string): boolean;
  close(): void;
};

export function openComputerStore(path: string): ComputerStore {
  const db = new Database(path);
  db.run("PRAGMA journal_mode = WAL");
  db.run(`
    CREATE TABLE IF NOT EXISTS account_computers (
      account_id    text NOT NULL,
      computer_id   text NOT NULL,
      name          text NOT NULL,
      public_key    text NOT NULL,
      registered_at integer NOT NULL,
      updated_at    integer NOT NULL,
      PRIMARY KEY (account_id, computer_id)
    )`);
  const upsert = db.prepare(`
    INSERT INTO account_computers (
      account_id, computer_id, name, public_key, registered_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (account_id, computer_id) DO UPDATE SET
      name = excluded.name,
      public_key = excluded.public_key,
      updated_at = excluded.updated_at
    RETURNING *`);
  const list = db.prepare(`
    SELECT * FROM account_computers
    WHERE account_id = ?
    ORDER BY updated_at DESC`);
  const remove = db.prepare(`
    DELETE FROM account_computers
    WHERE account_id = ? AND computer_id = ?
    RETURNING computer_id`);
  type Row = {
    account_id: string;
    computer_id: string;
    name: string;
    public_key: string;
    registered_at: number;
    updated_at: number;
  };
  const record = (row: Row): ComputerRecord => ({
    computerId: row.computer_id,
    accountId: row.account_id,
    name: row.name,
    publicKeyJwk: JSON.parse(row.public_key) as Record<string, unknown>,
    registeredAt: new Date(row.registered_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  });
  return {
    upsert(input) {
      const at = input.now ?? Date.now();
      const row = upsert.get(
        input.accountId,
        input.computerId,
        input.name,
        JSON.stringify(input.publicKeyJwk),
        at,
        at,
      ) as Row;
      return record(row);
    },
    list(accountId) {
      return (list.all(accountId) as Row[]).map(record);
    },
    remove(accountId, computerId) {
      return Boolean(remove.get(accountId, computerId));
    },
    close() {
      db.close();
    },
  };
}
