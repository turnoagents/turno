import { expect, test } from "bun:test";
import { COLOR_IDS, SHAPE_IDS } from "@/components/agents/bot-face-art";
import { FORBIDDEN_FACES, faceParts } from "@/components/agents/bot-face-seed";

test("no seed produces a forbidden pair, and every other pair is reachable", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 300000; i++) {
    const f = faceParts(`agent-${i}-${(i * 7919).toString(36)}`);
    for (const [s, c] of FORBIDDEN_FACES)
      expect(f.shape === s && f.color === c).toBe(false);
    seen.add(`${f.shape}/${f.color}`);
  }
  expect(seen.size).toBe(
    SHAPE_IDS.length * COLOR_IDS.length - FORBIDDEN_FACES.length,
  );
});
test("same seed, same face; empty seed still works", () => {
  expect(faceParts("abc")).toEqual(faceParts("abc"));
  expect(faceParts("")).toBeDefined();
});
