/**
 * Chart series palette bound to theme CSS tokens (`app/src/theme.css`, ported from
 * CopilotKit/OpenBot #2564 commit 6ee661ec012e45ec08064d56a614932daa1cd9a1, MIT).
 *
 * Models never pick raw colors; every series reads from theme tokens that automatically adapt
 * between light and dark mode.
 */
export const SERIES_COLOURS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--ring)",
] as const;

export function seriesColour(index: number): string {
  return SERIES_COLOURS[index % SERIES_COLOURS.length] as string;
}

/**
 * Semantic state tokens — kept separate from series colors so ordinary series never borrow
 * refusal red or status green.
 */
export const STATE_COLOURS = {
  positive: "var(--success)",
  caution: "var(--chart-2)",
  negative: "var(--destructive)",
} as const;
