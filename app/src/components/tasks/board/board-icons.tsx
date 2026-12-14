import {
  IconAlertSquareRoundedFilled,
  IconCellSignal1,
  IconCellSignal3,
  IconCellSignal5,
  IconCircle,
  IconCircleCheck,
  IconCircleDashed,
  IconCircleHalf2,
  IconMinus,
} from "@tabler/icons-react";
import type { CardPriority, CardStatus } from "@/lib/board/cards";
import { cn } from "@/lib/utils";

/*
 * The status and the priority of a card, drawn with the app's own icon set (Tabler) and the colours
 * the guide already has: the brand for what an agent is doing, the warning for what waits on the
 * person, green for done, red only for urgent (Figma 143:42587). No new colour.
 */
const STATUS: Record<CardStatus, { Icon: typeof IconCircle; tone: string }> = {
  backlog: { Icon: IconCircleDashed, tone: "text-muted-foreground" },
  todo: { Icon: IconCircle, tone: "text-muted-foreground" },
  in_progress: { Icon: IconCircleHalf2, tone: "text-(--text-brand)!" },
  in_review: { Icon: IconCircleHalf2, tone: "text-(--text-warning)!" },
  done: { Icon: IconCircleCheck, tone: "text-(--text-success)!" },
};

export function StatusIcon({
  status,
  className,
}: {
  status: CardStatus;
  className?: string;
}) {
  const { Icon, tone } = STATUS[status];
  return (
    <Icon
      aria-hidden="true"
      className={cn("size-4 shrink-0", tone, className)}
    />
  );
}

const PRIORITY: Record<
  CardPriority,
  { Icon: typeof IconCircle; tone: string }
> = {
  urgente: { Icon: IconAlertSquareRoundedFilled, tone: "text-destructive" },
  alta: { Icon: IconCellSignal5, tone: "text-foreground" },
  media: { Icon: IconCellSignal3, tone: "text-foreground" },
  baixa: { Icon: IconCellSignal1, tone: "text-foreground" },
  nenhuma: { Icon: IconMinus, tone: "text-muted-foreground/60" },
};

export function PriorityIcon({
  priority,
  className,
}: {
  priority: CardPriority;
  className?: string;
}) {
  const { Icon, tone } = PRIORITY[priority];
  return (
    <Icon
      aria-hidden="true"
      className={cn("size-4 shrink-0", tone, className)}
      stroke={2.25}
    />
  );
}
