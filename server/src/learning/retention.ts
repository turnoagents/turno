/**
 * Keeping the evidence only as long as it is useful (§ LEARN-LOOP, #115, fatia 2).
 *
 * WHAT THIS IS FOR. A signal is a decision the person made about what a Bot did. It is evidence for
 * a proposed skill, and once the proposal is made the raw decision has done its work — so it is kept
 * for `SIGNAL_RETENTION_DAYS` and then swept. Left unswept, the table grows one row per decision for
 * the life of the deployment, which for a personal product is the life of the person.
 *
 * WHY A SWEEP RATHER THAN A DELETE ON READ. Deleting on read would mean the evidence disappears the
 * moment somebody happens to look, which is not a retention rule but a race. The sweep runs on its own
 * schedule, from the same `repeatAfterEach` every other maintenance pass in this server uses, and it
 * deletes by age rather than by inspection.
 *
 * IT IS NOT PER PERSON ON PURPOSE. It reads no row to decide, it returns a count, and it is
 * maintenance — the same shape as the computer culler. A pass scoped to one person would have to be
 * driven by that person's requests, which is the worst place to put a deletion.
 */
import type { LearningSignals } from "./signals";

/** How often the sweep looks. A day is enough: the window is thirty. */
export const SIGNAL_SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;

export type SignalRetention = {
  /** One pass. Returns how many signals were removed. */
  sweep: () => Promise<number>;
};

export function createSignalRetention(options: {
  signals: Pick<LearningSignals, "sweepRetention">;
  /** Said out loud when a pass removes something, so an operator can see it happened. */
  log?: (line: Record<string, unknown>) => void;
  now?: () => Date;
}): SignalRetention {
  const now = options.now ?? (() => new Date());
  const log =
    options.log ??
    ((line: Record<string, unknown>) =>
      console.info(
        JSON.stringify({ type: "learning-signals-swept", ...line }),
      ));

  return {
    async sweep() {
      /*
       * A FAILED PASS IS NOT A CRASH. The caller is a repeating loop whose contract is that a throw
       * stops the loop for ever (`work/loop.ts`): a database that blinked once would switch retention
       * off until somebody restarted the pod, and the table would grow silently. So the failure is
       * answered here, with the count it could not take, and the next pass tries again.
       */
      try {
        const removed = await options.signals.sweepRetention();
        if (removed > 0)
          log({ removed, at: now().toISOString(), retentionDays: 30 });
        return removed;
      } catch (error) {
        log({
          removed: 0,
          failed: error instanceof Error ? error.name : "UnknownError",
          at: now().toISOString(),
        });
        return 0;
      }
    },
  };
}
