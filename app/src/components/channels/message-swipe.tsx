import { IconArrowBackUp } from "@tabler/icons-react";
import { motion, useReducedMotion, useTransform } from "motion/react";
import type { ReactNode } from "react";
import { useSwipeReply } from "@/hooks/use-swipe-reply";
import { cn } from "@/lib/utils";

/**
 * A message's bubble with the pull-to-reply and hold-for-menu gestures (#487, gesture v2).
 *
 * THE HINT SITS OUTSIDE THE MOVING BUBBLE. It appears between 16 and 48px, fills at 40 and gives the
 * `--pop` at the crossing; the bubble follows the finger through the hook's motion value. The hint's
 * fill comes from `data-crossed` on the row, so the drag never renders React.
 *
 * THE ROW IS THE WHOLE LINE, edge to edge, which is what lets a hold on the empty side (or a code
 * block, a table, a picture or a link) open the menu. The bubbles themselves keep their pointer
 * events; `touch-pan-y` leaves the vertical scroll to the browser until the hook decides.
 */
export function MessageSwipe({
  messageId,
  enabled,
  onReply,
  onOpenMenu,
  children,
}: {
  messageId: string;
  enabled: boolean;
  onReply: () => void;
  onOpenMenu: (rect: DOMRect) => (() => void) | undefined;
  children: ReactNode;
}) {
  const reduced = useReducedMotion() ?? false;
  const { x, scale, ref, handlers } = useSwipeReply({
    enabled,
    onReply,
    onLongPress: onOpenMenu,
  });
  const hintOpacity = useTransform(x, [0, 16, 48], [0, 0.45, 1]);
  const hintScale = useTransform(x, [0, 16, 32, 48], [0.6, 0.6, 1.1, 1]);

  return (
    <div
      className="group relative w-full touch-pan-y"
      data-swipe-message={messageId}
      ref={ref}
      {...handlers}
    >
      <motion.span
        aria-hidden
        className={cn(
          "pointer-events-none absolute top-1/2 left-1 z-0 grid size-8 -translate-y-1/2 place-items-center rounded-full border border-border bg-card text-muted-foreground",
          "group-data-[crossed=true]:border-primary group-data-[crossed=true]:bg-primary group-data-[crossed=true]:text-primary-foreground",
          reduced && "opacity-0 group-data-[crossed=true]:opacity-100",
        )}
        style={reduced ? undefined : { opacity: hintOpacity, scale: hintScale }}
      >
        <IconArrowBackUp className="size-4" />
      </motion.span>
      <motion.div className="relative z-10" style={{ x, scale }}>
        {children}
      </motion.div>
    </div>
  );
}
