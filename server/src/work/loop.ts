/**
 * Running something over and over, one at a time.
 *
 * A `setInterval` fires on the clock whether or not the last run has finished, which is right for
 * housekeeping that takes milliseconds and wrong for anything that takes a turn. The sweep this was
 * written for claims work with `for update skip locked`, so overlapping runs do not contend over the
 * same row: they each take a DIFFERENT batch, which is the worse failure. One delivery may run for
 * its whole deadline, and a two-second interval starts a hundred and fifty more sweeps while it
 * does, each claiming another batch and starting its own agent runs. The concurrency has no bound
 * but the backlog.
 *
 * So the next run is scheduled when the last one ends, and the gap is measured from the end rather
 * than from the start. An idle deployment also stops paying for a claim every two seconds.
 *
 * A sweep that consumes the work queue is also woken by `work/queue.ts`'s notification, so the
 * interval is only the fallback for a notification lost in transit. `kick` is that wake-up: it
 * coalesces into one run, and a kick while one is in flight runs once more when it ends rather than
 * starting a second one beside it.
 */
export type Repeating = {
  /** Stop scheduling. A run already in flight is left to finish. */
  stop: () => void;
  /** Run now, or once more when the current run ends. Several kicks collapse into one. */
  kick: () => void;
};

type Scheduled = { unref?: () => void; cancel?: () => void };

const realSchedule = (run: () => void, ms: number): Scheduled => {
  const timer = setTimeout(run, ms);
  return {
    unref: () => timer.unref?.(),
    cancel: () => clearTimeout(timer),
  };
};

export function repeatAfterEach(
  work: () => Promise<void>,
  everyMs: number,
  /**
   * The timer, so a test can drive this without waiting in real time.
   *
   * Defaulted rather than required: every caller in this deployment wants the real one, and a seam
   * nobody uses in production is a seam that can be wrong without anybody noticing.
   */
  schedule: (run: () => void, ms: number) => Scheduled = realSchedule,
): Repeating {
  let stopped = false;
  let running = false;
  let pending = false;
  let timer: Scheduled | undefined;

  const arm = (ms: number) => {
    if (stopped) return;
    timer = schedule(() => {
      timer = undefined;
      if (stopped) return;
      if (running) {
        pending = true;
        return;
      }
      running = true;
      /*
       * Both outcomes schedule the next run, and the failure is swallowed HERE rather than left to
       * `finally`.
       *
       * A loop that stopped the first time the database blinked would stay stopped until somebody
       * restarted the pod, silently. But `finally` re-raises what it caught, so `void work().finally`
       * keeps looping and leaves an unhandled rejection behind every failed run — which on Bun ends
       * the process by default, turning a blink into a crash loop.
       *
       * Swallowed rather than reported because the caller is the one that knows what a failure
       * means: `sweep` already logs its own. A caller that wants this to be loud should say so in
       * `work` rather than throwing past it.
       */
      void work().then(done, done);
    }, ms);
    // Unref'd where the timer supports it, so this never holds the process open on its own. A pod
    // draining should drain.
    timer.unref?.();
  };

  const done = () => {
    running = false;
    if (stopped) return;
    if (pending) {
      pending = false;
      arm(0);
      return;
    }
    arm(everyMs);
  };

  arm(everyMs);
  return {
    stop: () => {
      stopped = true;
      timer?.cancel?.();
      timer = undefined;
    },
    kick: () => {
      if (stopped) return;
      if (running) {
        pending = true;
        return;
      }
      timer?.cancel?.();
      arm(0);
    },
  };
}
