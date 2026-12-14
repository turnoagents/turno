import { readFile, writeFile } from "node:fs/promises";
import { type LedgerRow, parseUsageLedger } from "./usage-ledger";

/**
 * Reads the proxy's ledger from the byte offset the platform last committed. Only complete lines are
 * read; a line still being written waits for the next call. `commit` moves the offset forward, so a
 * failed cost write is retried next time instead of being lost or counted twice.
 */
export async function readLedgerSince(
  ledgerPath: string,
  cursorPath: string,
): Promise<{ rows: LedgerRow[]; commit: () => Promise<void> }> {
  const offset = await readCursor(cursorPath);
  let bytes: Buffer;
  try {
    bytes = await readFile(ledgerPath);
  } catch {
    return { rows: [], commit: async () => {} };
  }
  if (offset >= bytes.length) return { rows: [], commit: async () => {} };
  const tail = bytes.subarray(offset);
  const lastNewline = tail.lastIndexOf(0x0a);
  if (lastNewline < 0) return { rows: [], commit: async () => {} };
  const complete = tail.subarray(0, lastNewline + 1);
  const next = offset + complete.length;
  return {
    rows: parseUsageLedger(complete.toString("utf8")),
    commit: async () => {
      await writeFile(cursorPath, String(next), { mode: 0o600 });
    },
  };
}

async function readCursor(path: string): Promise<number> {
  try {
    const value = Number((await readFile(path, "utf8")).trim());
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  } catch {
    return 0;
  }
}
