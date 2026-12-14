import { IconFile, IconX } from "@tabler/icons-react";
import { motion, useReducedMotion } from "motion/react";
import { useTranslation } from "react-i18next";

import { Skeleton } from "@/components/ui/skeleton";
import { EASE_OUT, ENTRANCE_SECONDS } from "@/lib/motion";
import { Collapse } from "./collapse";

/**
 * WHAT IS ON THE COMPOSER, DRAWN AS ITS OWN ROW ACROSS THE TOP.
 *
 * `PromptArea` will draw this strip itself, given `images` and `files`, and it did until this
 * existed. Three things were wrong with that, and all three come from the same fact: the strip is
 * inside the editor's column, and on the compact composer that column is the MIDDLE of a row whose
 * first child is the attach button.
 *
 * So the strip started 42px in from the composer's left edge, hanging off nothing, instead of
 * lining up with the frame the way every reference composer draws it. Its thumbnails are a
 * hardcoded `h-16 w-16` with no prop to say otherwise. And its padding is a hardcoded `pb-2`,
 * which this file previously reached in and overrode by class name.
 *
 * Each of those could be forced from outside with a selector into somebody else's DOM, and for a
 * while one of them was. Three of them stacked is a component we have forked in CSS without saying
 * so, and it breaks silently on the next `prompt-area` release. Fifty lines of our own markup is
 * the cheaper of the two.
 *
 * Both composer branches use this, so there is one strip in the app rather than a compact one and
 * a full-size one that drift.
 */

/**
 * `url` is empty while the upload is in flight — the SDK has no bytes to point at yet — which is
 * why `loading` is not merely cosmetic here: an `<img src="">` re-requests the whole page in some
 * browsers, and React says so in the console.
 */
export type StagedImage = {
  id: string;
  url: string;
  alt?: string;
  loading: boolean;
};

export type StagedFile = {
  id: string;
  name: string;
  size?: number;
  loading: boolean;
  /**
   * The model reads at most MAX_EXTRACTED_CHARACTERS of a text file, while
   * the pick ceiling is MAX_FILE_BYTES. A file over the first may be read
   * truncated — warned on the tile, never refused.
   */
  mayTruncate?: boolean;
  /** A long paste (`pasted-text.ts`): pressing the tile puts its words back in the message box. */
  pasted?: boolean;
};

/**
 * One attachment chip: 32 high, radius 8, a hairline, on `bg/sunken` (the skin's pane colour), the
 * name in the small label style. Its own `×` sits inside it, so nothing hangs off a corner that the
 * strip's `overflow-hidden` collapse would clip.
 */
const CHIP =
  "relative flex h-8 max-w-60 items-center gap-2 rounded-md border border-border bg-(--app-pane) pr-1 pl-2 font-medium text-xs";

export function AttachmentStrip({
  files,
  images,
  onEdit,
  onRemove,
}: {
  files: readonly StagedFile[];
  images: readonly StagedImage[];
  /** Put a pasted tile's words back in the message box, to edit them. */
  onEdit?: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const { t } = useTranslation();
  const occupied = images.length > 0 || files.length > 0;

  return (
    /*
     * `items-start` rather than a stretch, so a wrapped second line of thumbnails sits under the
     * first rather than growing to match the tallest thing on its own line.
     *
     * The list stays mounted while empty, which is what gives `Collapse` something to measure: a
     * box with nothing in it cannot report the height it is meant to animate to.
     *
     * `aria-hidden` is the price of that, and it is not optional. Height 0 under `overflow-hidden`
     * is a VISUAL state and nothing more — it does not take an element out of the accessibility
     * tree the way `display: none` does. Left as it was, a composer carrying nothing still offered
     * a screen reader a labelled list to walk into and announce as "Attachments, list, 0 items".
     * Empty and unheard is the state we want; empty is only half of it.
     *
     * Hiding a subtree that contains something focusable is its own defect, and this cannot commit
     * it: `occupied` is false exactly when both lists are empty, so there is nothing inside to
     * reach when the attribute is on.
     */
    <Collapse open={occupied}>
      <ul
        aria-hidden={!occupied}
        aria-label={t("Attachments")}
        className="flex max-h-[72px] flex-wrap items-start gap-2 overflow-y-auto pb-2"
      >
        {images.map((image) => (
          <Staged className={CHIP} key={image.id}>
            {image.loading || image.url === "" ? (
              /*
               * The placeholder stands in for the picture, so it carries the picture's role and
               * the picture's name — otherwise the chip is a shape and nothing else, and the only
               * thing a screen reader finds in it is a button offering to remove something
               * unnamed. The file chip has said "Uploading…" in plain text since it was written.
               *
               * A name, not an announcement. `role="status"` would make each of these a live
               * region, and a paste of eight images would interrupt eight times to say so.
               */
              <Skeleton
                aria-label={`${image.alt ?? t("Attachment")}, uploading`}
                className="size-5 shrink-0 rounded-sm"
                role="img"
              />
            ) : (
              <img
                alt={image.alt ?? t("Attachment")}
                className="size-5 shrink-0 rounded-sm border border-border object-cover"
                src={image.url}
              />
            )}
            <span className="min-w-0 truncate" title={image.alt}>
              {image.alt ?? t("Attachment")}
            </span>
            <RemoveButton
              name={image.alt ?? t("Attachment")}
              onRemove={() => onRemove(image.id)}
            />
          </Staged>
        ))}
        {files.map((file) => (
          /*
           * A chip like the pictures' — icon (or thumbnail), name, size, ×, on the sunken fill with
           * a radius of 8 (design system, 20/11) — so a message carrying both reads as one row of
           * attachments. The old 160 × 80 tiles are gone: a chip is 32 high and the box opens to
           * two rows for it, as the CEO's one-line-at-rest rule says it should.
           */
          <Staged className={CHIP} key={file.id}>
            <IconFile
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 truncate" title={file.name}>
              {file.name}
            </span>
            {file.loading ? (
              <span className="shrink-0 font-normal text-muted-foreground">
                {t("Uploading…")}
              </span>
            ) : file.size === undefined ? null : (
              /*
               * ON THE NAME'S LINE, with the truncation warning folded in as "may be cut": the
               * chip is one line high, and `title` carries the sentence that actually explains it.
               * `formatBytes` is unbounded, so the size never wraps — the name is what gives.
               */
              <span
                className="shrink-0 font-normal text-muted-foreground"
                title={
                  file.mayTruncate === true
                    ? "The agent reads only the first 120,000 characters of this file."
                    : undefined
                }
              >
                {formatBytes(file.size)}
                {file.mayTruncate === true ? " · may be cut" : null}
              </span>
            )}
            {file.pasted && onEdit && !file.loading ? (
              <button
                aria-label={t("Edit {{name}} in the message box", {
                  name: file.name,
                })}
                className="absolute inset-0 cursor-pointer rounded-md outline-none transition-colors hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50"
                onClick={() => onEdit(file.id)}
                title={t("Edit in the message box")}
                type="button"
              />
            ) : null}
            <RemoveButton name={file.name} onRemove={() => onRemove(file.id)} />
          </Staged>
        ))}
      </ul>
    </Collapse>
  );
}

/**
 * One tile, arriving.
 *
 * Entrance only. It leaves the instant it is removed, because that is what the person asked for and
 * because an element held on screen by an animation is an element a test cannot prove is gone — see
 * the note on the collapse above.
 *
 * `layout` is what keeps the removal from reading as a glitch anyway: the tiles to the right of the
 * one that went slide into its place over the same 200ms rather than jumping on a single frame. It
 * is also why `scale` is motion's own prop here, where the rest of this app writes full transform
 * strings for hardware acceleration — a layout animation composes its own transform, and a literal
 * `transform` in `animate` would be overwritten by it mid-flight.
 */
function Staged({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const shouldReduceMotion = useReducedMotion();

  return (
    <motion.li
      animate={{ opacity: 1, scale: 1 }}
      className={className ? `relative ${className}` : "relative"}
      initial={{ opacity: 0, scale: shouldReduceMotion ? 1 : 0.85 }}
      layout
      transition={{ duration: ENTRANCE_SECONDS, ease: EASE_OUT }}
    >
      {children}
    </motion.li>
  );
}

/**
 * The label names the file, because a composer carrying four attachments otherwise offers a screen
 * reader four buttons all called "Remove".
 *
 * Inside the tile rather than hanging off its corner: the strip animates its own height inside an
 * `overflow-hidden` box, and anything outside the tile is clipped while that runs.
 */
function RemoveButton({
  name,
  onRemove,
}: {
  name: string;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      aria-label={t("Remove {{name}}", { name })}
      className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      onClick={onRemove}
      type="button"
    >
      <IconX aria-hidden className="size-3.5" />
    </button>
  );
}

/**
 * Whole kilobytes below a megabyte and one decimal above it. A staged attachment is capped at 8MB
 * (`shared/attachments.ts`), so this never has to reach gigabytes, and "0.1MB" for a 100KB text
 * file tells the reader less than "98KB" does.
 */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}
