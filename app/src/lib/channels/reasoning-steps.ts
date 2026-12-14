/**
 * The reasoning summary, split into the steps a person reads (#454).
 *
 * A first line becomes the title and the rest its explanation. Providers write the summary with
 * markdown headings or a bold-only first line, so both are accepted; a block with no short first
 * line is one untitled step.
 *
 * Pure, and not a component: the composer's working band reads the same titles the transcript's
 * reasoning row draws, without mounting either.
 */
export function reasoningSteps(
  text: string,
): { title: string; summary: string }[] {
  return text
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block.trim().split("\n");
      let title = (lines[0] ?? "").trim();
      const rest = lines.slice(1).join("\n").trim();
      title = title
        .replace(/^#{1,6}\s*/, "")
        .replace(/^\*\*(.+)\*\*$/, "$1")
        .trim();
      if (!rest && title.length > 80) return { title: "", summary: title };
      if (!rest && !title) return { title: "", summary: "" };
      return { title, summary: rest };
    })
    .filter((step) => step.title || step.summary);
}

/** Whole seconds between two ISO timestamps, or undefined when missing/invalid/reversed. */
export function secondsBetween(from?: string, to?: string): number | undefined {
  if (from === undefined || to === undefined) return undefined;
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start)
    return undefined;
  return Math.round((end - start) / 1000);
}

/** Human-readable duration for thinking/work labels (`4s`, `1m 12s`). */
export function formatThinkingDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return whole < 60 ? `${whole}s` : `${Math.floor(whole / 60)}m ${whole % 60}s`;
}
