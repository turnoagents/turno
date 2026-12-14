import { desc, eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { fxRates } from "../db/schema";

/**
 * The dollar rate the panels convert with, stored by day.
 *
 * The rate is an input, not a constant: a call cost in dollars, and the real the person sees is
 * that number times the day's rate. Storing it with the day keeps a past cost from moving when the
 * real moves. `admin` wins over a rate an operator set in the environment.
 */
export function createFxStore(options: {
  database: Database;
  environment?: Record<string, string | undefined>;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const environment = options.environment ?? process.env;

  const today = () => new Date(now()).toISOString().slice(0, 10);

  return {
    async latest(): Promise<{ day: string; brlPerUsdE4: number } | null> {
      const [row] = await options.database
        .select({
          day: fxRates.day,
          brlPerUsdE4: fxRates.brlPerUsdE4,
        })
        .from(fxRates)
        .orderBy(desc(fxRates.day))
        .limit(1);
      return row ?? null;
    },

    async set(brlPerUsd: number, source: "admin" | "bcb"): Promise<void> {
      const e4 = Math.round(brlPerUsd * 10_000);
      if (!Number.isFinite(e4) || e4 <= 0 || e4 > 100_000)
        throw new Error("The exchange rate is not a valid number.");
      await options.database
        .insert(fxRates)
        .values({ day: today(), brlPerUsdE4: e4, source })
        .onConflictDoUpdate({
          target: fxRates.day,
          set: { brlPerUsdE4: e4, source },
        });
    },

    /** Seed today's rate from the operator's environment once, when nobody has set one. */
    async seedFromEnvironment(): Promise<void> {
      const [row] = await options.database
        .select({ day: fxRates.day })
        .from(fxRates)
        .where(eq(fxRates.day, today()))
        .limit(1);
      if (row) return;
      const raw = environment.OPENBOT_USD_BRL?.trim();
      const value = raw ? Number(raw) : NaN;
      if (Number.isFinite(value) && value > 0) await this.set(value, "admin");
    },
  };
}

export type FxStore = ReturnType<typeof createFxStore>;
