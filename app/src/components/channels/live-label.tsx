import { useEffect, useRef, useState } from "react";

/**
 * How long one phrase of the live line stays before the next one replaces it (#670).
 *
 * A turn can emit several step phrases within a second; redrawing each one made the line look like
 * it was stuttering even though the work was moving. The latest phrase waits here until the current
 * one has had its time, and the ones in between are skipped rather than flashed.
 */
export const LIVE_LABEL_MIN_MS = 700;

/**
 * The working line's phrase, changed at a readable pace.
 *
 * THE OLD PHRASE FADES OUT WHILE THE NEW ONE FADES IN, 150 ms, and the line's height never changes:
 * both are absolutely stacked in the same inline box. `prefers-reduced-motion` drops the animation
 * in CSS and leaves only the text swap.
 */
export function LiveLabel({
  text,
  minMs = LIVE_LABEL_MIN_MS,
}: {
  text: string;
  /** The test seam; production uses {@link LIVE_LABEL_MIN_MS}. */
  minMs?: number;
}) {
  const [shown, setShown] = useState(text);
  const [leaving, setLeaving] = useState<string | null>(null);
  const shownRef = useRef(text);
  const pendingRef = useRef(text);
  const lastAtRef = useRef(Date.now());
  const waitRef = useRef<number | null>(null);
  const leaveRef = useRef<number | null>(null);

  useEffect(() => {
    pendingRef.current = text;
    if (text === shownRef.current) {
      if (waitRef.current !== null) {
        window.clearTimeout(waitRef.current);
        waitRef.current = null;
      }
      return;
    }
    // One commit is already on its way; it will read the latest phrase when it fires.
    if (waitRef.current !== null) return;
    const wait = Math.max(0, minMs - (Date.now() - lastAtRef.current));
    const commit = () => {
      waitRef.current = null;
      const next = pendingRef.current;
      if (next === shownRef.current) return;
      setLeaving(shownRef.current);
      shownRef.current = next;
      setShown(next);
      lastAtRef.current = Date.now();
      if (leaveRef.current !== null) window.clearTimeout(leaveRef.current);
      leaveRef.current = window.setTimeout(() => {
        leaveRef.current = null;
        setLeaving(null);
      }, 160);
    };
    if (wait === 0) commit();
    else waitRef.current = window.setTimeout(commit, wait);
  }, [minMs, text]);

  useEffect(
    () => () => {
      if (waitRef.current !== null) window.clearTimeout(waitRef.current);
      if (leaveRef.current !== null) window.clearTimeout(leaveRef.current);
    },
    [],
  );

  return (
    <span className="relative inline-flex min-w-0 max-w-full overflow-hidden">
      {leaving === null ? null : (
        <span aria-hidden className="work-label-out absolute inset-0 truncate">
          {leaving}
        </span>
      )}
      <span className="work-label-in truncate" key={shown}>
        {shown}
      </span>
    </span>
  );
}
