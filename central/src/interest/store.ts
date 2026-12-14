import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";

export type InterestUsage = "solo" | "team" | null;

export type InterestSignupRecord = {
  id: string;
  accountId: string;
  email: string | null;
  segment: string | null;
  usage: InterestUsage;
  wantsBusiness: boolean;
  createdAt: string;
  notifiedAt: string | null;
};

export type InterestStore = {
  record(input: {
    accountId: string;
    email?: string | null;
    segment?: string | null;
    usage?: InterestUsage;
    wantsBusiness: boolean;
    now?: number;
  }): InterestSignupRecord;
  list(): InterestSignupRecord[];
  close(): void;
};

type RawRow = {
  id: string;
  account_id: string;
  email: string | null;
  segment: string | null;
  usage: string | null;
  wants_business: number;
  created_at: number;
  notified_at: number | null;
};

function toRecord(row: RawRow): InterestSignupRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    email: row.email,
    segment: row.segment,
    usage: row.usage === "solo" || row.usage === "team" ? row.usage : null,
    wantsBusiness: row.wants_business === 1,
    createdAt: new Date(row.created_at).toISOString(),
    notifiedAt:
      row.notified_at === null ? null : new Date(row.notified_at).toISOString(),
  };
}

/**
 * Stores team and business interest signals sent from onboarding ("About you", #505/#809).
 *
 * `notified_at` starts null until an email transport is wired behind `InterestNotifier`.
 */
export function openInterestStore(path: string): InterestStore {
  const db = new Database(path);
  db.run("PRAGMA journal_mode = WAL");
  db.run(`
    CREATE TABLE IF NOT EXISTS interest_signups (
      id             text PRIMARY KEY,
      account_id     text NOT NULL,
      email          text,
      segment        text,
      usage          text,
      wants_business integer NOT NULL DEFAULT 0,
      created_at     integer NOT NULL,
      notified_at    integer
    )`);

  const insert = db.prepare(`
    INSERT INTO interest_signups (
      id, account_id, email, segment, usage, wants_business, created_at, notified_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
    RETURNING *`);

  const listAll = db.prepare(`
    SELECT * FROM interest_signups
    ORDER BY created_at DESC`);

  return {
    record(input) {
      const id = randomUUID();
      const at = input.now ?? Date.now();
      const row = insert.get(
        id,
        input.accountId,
        input.email ?? null,
        input.segment ?? null,
        input.usage ?? null,
        input.wantsBusiness ? 1 : 0,
        at,
      ) as RawRow;
      return toRecord(row);
    },
    list() {
      return (listAll.all() as RawRow[]).map(toRecord);
    },
    close() {
      db.close();
    },
  };
}
