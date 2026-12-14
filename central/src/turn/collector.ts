import { open, stat } from "node:fs/promises";
import { ingestCoturnLine, type TurnUsageStore } from "./usage";

/**
 * Tails coturn's log file into the usage store (#302).
 *
 * The collector is deliberately dumb: it reads whatever coturn appended since the last pass, feeds
 * complete `peer usage` lines through the same parser the tests use, and keeps a partial last line
 * for the next pass. The event hash in the store makes a restart, a replayed file or a duplicated
 * line harmless.
 *
 * It runs in the central, which has the coturn log mounted read-only. If the log rotates, the
 * smaller size is treated as a new file; the next lines are read from the start.
 */

export type TurnLogCollector = {
  /** Reads what is pending now; the interval calls it too. */
  flush(): Promise<void>;
  stop(): void;
};

export function startTurnLogCollector(options: {
  path: string;
  store: TurnUsageStore;
  intervalMs?: number;
  /** A line ingested, for the central's log; never the line's text. */
  onIngest?: (result: {
    deviceId: string;
    bytes: number;
    duplicate: boolean;
  }) => void;
  onError?: (error: unknown) => void;
}): TurnLogCollector {
  let offset = 0;
  let remainder = "";
  let reading = false;
  let stopped = false;

  async function flush(): Promise<void> {
    if (reading || stopped) return;
    reading = true;
    try {
      const info = await stat(options.path);
      if (info.size < offset) {
        offset = 0;
        remainder = "";
      }
      if (info.size === offset) return;
      const length = info.size - offset;
      const handle = await open(options.path, "r");
      const buffer = Buffer.alloc(length);
      try {
        await handle.read(buffer, 0, length, offset);
      } finally {
        await handle.close();
      }
      offset = info.size;
      const text = remainder + buffer.toString("utf8");
      const lines = text.split("\n");
      remainder = lines.pop() ?? "";
      for (const line of lines) {
        const result = ingestCoturnLine(options.store, line);
        if (result.ok && !result.duplicate)
          options.onIngest?.({
            deviceId: result.deviceId,
            bytes: result.bytes,
            duplicate: false,
          });
      }
    } catch (error) {
      // The log may not exist yet, or be between rotations; the next pass tries again.
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT")
        options.onError?.(error);
    } finally {
      reading = false;
    }
  }

  const timer = setInterval(() => void flush(), options.intervalMs ?? 1_000);
  void flush();

  return {
    flush,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
