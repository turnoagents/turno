import { BrandMark, MARK_TILE } from "@/components/marks/brand-mark";
import { markFor } from "@/lib/marks";
import { cn } from "@/lib/utils";

/**
 * A framework's own mark, beside its name.
 *
 * Draws nothing when the brand has no mark, and `shared/marks/README.md` is explicit about why
 * nothing is drawn to fill the gap: a monogram we drew would read as the vendor's own, which is the
 * thing a trade mark holder actually objects to. The caller draws the name either way, so a row
 * without a mark is not a lesser one.
 *
 * Decorative, always: `alt=""` and `aria-hidden`, because the name is already there in text and a
 * screen reader announcing "LangGraph LangGraph" is worse than one announcing it once.
 */
/** The column every row reserves, marked or not, so the names beside it line up. */
export { MARK_TILE };

export function HarnessMark({
  id,
  name,
  className,
}: {
  id: string | null;
  name: string;
  /** A smaller tile where the row is smaller, such as the model picker's. Merged over the default. */
  className?: string;
}) {
  const uri = markFor(id);
  /*
   * An empty box of the same size, not nothing. A row with no mark ("An agent you already run", or
   * a brand that publishes none) in a collapsed box started its name a tile's width to the left of
   * the rest — a ragged list rather than a row without artwork. Reserving the column draws no mark and invents none, which is
   * what the README forbids; it only keeps the names in line.
   */
  if (!uri)
    return <span aria-hidden="true" className={cn(MARK_TILE, className)} />;
  return <BrandMark className={className} id={id} name={name} />;
}
