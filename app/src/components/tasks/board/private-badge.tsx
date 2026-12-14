import { IconLock } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { BoardCard } from "@/lib/board/cards";

/**
 * A card only its owner sees (`shared === false`). The server leaves the field out until the privacy
 * column ships, and a card without it is shared, so nothing is marked by mistake.
 */
export function isPrivateCard(card: Pick<BoardCard, "shared">): boolean {
  return card.shared === false;
}

/**
 * Whether the label says anything. On a solo workspace every card is the person's own, so "Private"
 * would sit on all of them and inform nothing; and until the deployment has said which it is, the
 * label waits rather than flashing on a solo board.
 */
export function showsPrivateLabel(
  card: Pick<BoardCard, "shared">,
  workspace: "solo" | "company" | undefined,
): boolean {
  return workspace === "company" && isPrivateCard(card);
}

/**
 * The quiet "Privado" label: the app's own lock, the neutral badge, no colour of its own. The hint is
 * the whole explanation; in the panel the badge takes the keyboard focus, and a card's own button is
 * what the keyboard reaches on the board.
 */
export function PrivateBadge({
  className,
  focusable = false,
}: {
  className?: string;
  /** In the card the whole card is the button, so the badge is not a second stop for the keyboard. */
  focusable?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className="inline-flex rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            tabIndex={focusable ? 0 : undefined}
          />
        }
      >
        <Badge className={className}>
          <IconLock aria-hidden="true" className="size-3" />
          {t("Private")}
        </Badge>
      </TooltipTrigger>
      {/* Below the badge and lined up with its start: above it the hint sat on the card's title at 390 px. */}
      <TooltipContent align="start" side="bottom">
        {t("Only you see this card")}
      </TooltipContent>
    </Tooltip>
  );
}
