import { IconHelpCircle } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/**
 * The small "?" beside a label that needs one sentence more than the row can hold.
 *
 * A button, not a hover-only span: a tooltip that opens on pointer hover alone is a sentence a
 * keyboard user never reads. The trigger takes focus, and the hint is its accessible name, so the
 * same words reach a screen reader whether or not the popup is drawn.
 */
export function InfoTip({
  label,
  text,
  className,
}: {
  /** What the question is about, for the accessible name. */
  label: string;
  /** The sentence itself. Keep it short enough to read in one go. */
  text: string;
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={text ? `${label}: ${text}` : label}
            className={className}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <IconHelpCircle className="size-3.5" />
          </Button>
        }
      />
      <TooltipContent className="block text-pretty">{text}</TooltipContent>
    </Tooltip>
  );
}
