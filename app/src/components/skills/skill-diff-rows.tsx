import { structuredPatch } from "diff";
import { useTranslation } from "react-i18next";
import { byPosition } from "@/components/gallery/positions";
import { cn } from "@/lib/utils";

type Row = { kind: "add" | "del" | "same" | "gap"; text: string };

/**
 * One revision as unified diff rows, at the weight of the chat's own file diff.
 *
 * The pattern is the app's existing one (`DiffCard`, components/channels/coding-tool-cards.tsx): a
 * removed line tinted red with a "−", an added one green with a "+", unchanged lines dimmed, and a
 * "⋯" between hunks. It is rebuilt here rather than imported because that card is built around a
 * file path and a tool outcome, neither of which a skill has.
 *
 * `before` is the text the revision replaced; it is null only when the server could not say, and
 * then everything the current text holds is shown as added — which is what "the revision created
 * the skill" looks like. The two instruction texts are passed in, never fetched here.
 */
export function SkillDiffRows({
  after,
  before,
  context = 3,
}: {
  /** The skill's instructions as this revision left them. */
  after: string;
  /** Its instructions before the revision, or null when they are not available. */
  before: string | null;
  /** Unchanged lines kept around each change; the dialog keeps more than the chat's card does. */
  context?: number;
}) {
  const { t } = useTranslation();
  const rows = diffRows(before ?? "", after, context);
  const added = rows.filter((row) => row.kind === "add").length;
  const removed = rows.filter((row) => row.kind === "del").length;
  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
        <span className="text-muted-foreground text-xs">
          {before === null
            ? t("Created in this revision")
            : t("Before and after this revision")}
        </span>
        <span className="ml-auto flex gap-2 font-mono text-xs">
          {added ? (
            <span className="text-emerald-700 dark:text-emerald-400">
              +{added}
            </span>
          ) : null}
          {removed ? (
            <span className="text-red-700 dark:text-red-400">−{removed}</span>
          ) : null}
        </span>
      </div>
      {rows.length ? (
        /*
         * A DIFF SCROLLS SIDEWAYS ONLY WHERE THERE IS WIDTH FOR IT. On a phone the same lines wrap
         * instead: a 390px dialog with a sideways scroll hides the end of every changed sentence,
         * which is the only part of the comparison anybody opened it for.
         */
        <div className="overflow-x-auto py-1.5 font-mono text-xs leading-5 max-sm:overflow-x-visible">
          <div className="w-max min-w-full max-sm:w-auto max-sm:min-w-0">
            {/* A diff is a fixed list once computed: an item's position is its identity. */}
            {byPosition(rows).map(({ item: row, key }) =>
              row.kind === "gap" ? (
                <div
                  aria-hidden
                  className="px-4 text-muted-foreground"
                  key={key}
                >
                  ⋯
                </div>
              ) : (
                <div
                  className={cn(
                    "flex px-4 whitespace-pre max-sm:whitespace-pre-wrap",
                    row.kind === "add" &&
                      "bg-emerald-500/10 dark:bg-emerald-500/15",
                    row.kind === "del" && "bg-red-500/10 dark:bg-red-500/15",
                    row.kind === "same" && "text-muted-foreground",
                  )}
                  key={key}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "w-4 shrink-0 select-none",
                      row.kind === "add" &&
                        "text-emerald-700 dark:text-emerald-400",
                      row.kind === "del" && "text-red-700 dark:text-red-400",
                    )}
                  >
                    {row.kind === "add" ? "+" : row.kind === "del" ? "−" : " "}
                  </span>
                  <span>{row.text || " "}</span>
                </div>
              ),
            )}
          </div>
        </div>
      ) : (
        <p className="px-4 py-3 text-muted-foreground text-sm">
          {t("These two versions read the same.")}
        </p>
      )}
    </div>
  );
}

/** The two texts as hunks of up to `context` unchanged lines around each change. */
function diffRows(
  before: string,
  after: string,
  context: number,
): readonly Row[] {
  const patch = structuredPatch("", "", before, after, undefined, undefined, {
    context,
  });
  const rows: Row[] = [];
  for (const [index, hunk] of patch.hunks.entries()) {
    if (index > 0) rows.push({ kind: "gap", text: "" });
    for (const line of hunk.lines) {
      // "\ No newline at end of file" is about the patch format, not the text.
      if (line.startsWith("\\")) continue;
      const mark = line.charAt(0);
      rows.push({
        kind: mark === "+" ? "add" : mark === "-" ? "del" : "same",
        text: line.slice(1),
      });
    }
  }
  return rows;
}
