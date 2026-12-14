/**
 * Fingers for the #487 gesture, generated from fixed seeds.
 *
 * WHY THIS EXISTS. The old e2e drew a perfect straight line in even steps on Chromium, and that
 * passed while the iPhone failed. A thumb starts slow, bends in an arc, trembles, and sometimes
 * flicks; a scroll starts still and leans. Each seed below produces the same path every run, so the
 * red table on the base and the green table on the new hook are the same fingers.
 *
 * THE PIXEL'S SERIES IS 0x487D/0x487E/0x487F. The Sentinel's plan uses 0x487A/0x487B/0x487C; the
 * two sets must not overlap, and each side runs its own.
 *
 * `t` is milliseconds from the first touch. The driver sleeps to each `t`, because the hook reads
 * real timestamps for the velocity and the hold.
 */

export type FingerKind = "pull" | "scroll" | "hold";

export type FingerPoint = { x: number; y: number; t: number };

export type Finger = {
  seed: number;
  kind: FingerKind;
  points: FingerPoint[];
};

/** A tiny seeded PRNG: the same seed is the same finger on every machine. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export type Start = { x: number; y: number };

const PULL_PAUSE_RANDOM_MS = 190;
const PULL_TREMOR_PX = 3;
const SCROLL_PAUSE_MS = 200;
const SCROLL_TREMOR_PX = 2;
const HOLD_MS = 520;
const HOLD_TREMOR_PX = 4;

/**
 * A rightwards pull with the thumb's own shape.
 *
 * The arc starts nearly horizontal — the decision at 8px has to see a horizontal finger — and bends
 * up to 42° by the end. The movement is ease-in unless the seed is a flick: 45px in 90ms, the case
 * the old 64px-on-release rule could never accept.
 */
export function pullFinger(seed: number, start: Start): Finger {
  const random = mulberry32(seed);
  const flick = random() < 0.25;
  const bend = (random() * 0.84 - 0.42) * (Math.PI / 2);
  const distance = flick ? 45 + random() * 12 : 70 + random() * 55;
  const duration = flick ? 90 : 360 + random() * 300;
  const steps = flick ? 4 : 14;
  // A real thumb rests 60–250ms before the pull; the seed decides.
  const pause = 60 + random() * PULL_PAUSE_RANDOM_MS;
  const points: FingerPoint[] = [
    { ...start, t: 0 },
    { ...start, t: pause },
  ];
  for (let step = 1; step <= steps; step += 1) {
    const progress = step / steps;
    // An ease-in start, so the first 8px take longer than the last 8px; the arc bends late.
    const eased = flick ? progress : progress * progress;
    const angle = bend * eased;
    const tremor = progress > 0.15 ? PULL_TREMOR_PX : 0;
    const x =
      start.x +
      Math.cos(angle) * distance * eased +
      (random() * 2 - 1) * tremor;
    const y =
      start.y +
      Math.sin(angle) * distance * eased +
      (random() * 2 - 1) * tremor;
    points.push({
      x,
      y,
      t: pause + duration * progress,
    });
  }
  return { seed, kind: "pull", points };
}

/**
 * A scroll that starts still and then leans up to 35° from vertical.
 *
 * It must never become a quote and must move the transcript. The first move is under the 8px
 * decision distance, so the hook has to accumulate before judging, as it does for a real thumb.
 */
export function scrollFinger(seed: number, start: Start): Finger {
  const random = mulberry32(seed);
  const leaningLeft = random() < 0.5;
  const fromVertical = (random() * 35 * Math.PI) / 180;
  const distance = 130 + random() * 70;
  const duration = 380 + random() * 280;
  const steps = 16;
  const points: FingerPoint[] = [
    { ...start, t: 0 },
    { ...start, t: SCROLL_PAUSE_MS },
  ];
  const direction = random() < 0.5 ? -1 : 1;
  for (let step = 1; step <= steps; step += 1) {
    const progress = step / steps;
    const eased = progress * progress * (3 - 2 * progress);
    const dy = Math.cos(fromVertical) * distance * eased * direction;
    const dx =
      Math.sin(fromVertical) * distance * eased * (leaningLeft ? -1 : 1);
    const tremor = progress > 0.1 ? SCROLL_TREMOR_PX : 0;
    points.push({
      x: start.x + dx + (random() * 2 - 1) * tremor,
      y: start.y + dy + (random() * 2 - 1) * tremor,
      t: SCROLL_PAUSE_MS + duration * progress,
    });
  }
  return { seed, kind: "scroll", points };
}

/**
 * A hold that trembles up to 4px each way, under the 10px tolerance.
 *
 * It lasts 520ms: past the 420ms the design asks for, so a release at the end still finds the menu
 * open, and the extra 100ms leaves room for the tremor and a slow CDP event.
 */
export function holdFinger(seed: number, start: Start): Finger {
  const random = mulberry32(seed);
  const points: FingerPoint[] = [{ ...start, t: 0 }];
  const steps = 8;
  for (let step = 1; step <= steps; step += 1) {
    points.push({
      x: start.x + (random() * 2 - 1) * HOLD_TREMOR_PX,
      y: start.y + (random() * 2 - 1) * HOLD_TREMOR_PX,
      t: (HOLD_MS * step) / steps,
    });
  }
  return { seed, kind: "hold", points };
}

/** The Pixel's fixed series; the Sentinel's 0x487A/B/C are deliberately different. */
export function pixelSeeds(kind: FingerKind, count: number): number[] {
  const base =
    kind === "pull" ? 0x487d0001 : kind === "scroll" ? 0x487e0001 : 0x487f0001;
  return Array.from({ length: count }, (_, index) => base + index);
}

export function finger(kind: FingerKind, seed: number, start: Start): Finger {
  if (kind === "pull") return pullFinger(seed, start);
  if (kind === "scroll") return scrollFinger(seed, start);
  return holdFinger(seed, start);
}
