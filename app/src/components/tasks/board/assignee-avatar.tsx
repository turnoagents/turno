import { ChannelAvatar } from "@/components/channels/avatar";
import type { Assignee } from "@/lib/board/cards";
import { useMacImage } from "@/lib/remote/use-mac-image";

/** Up to two letters: the first letters of the first and the last word. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = words[0] ?? "";
  const last = words.length > 1 ? (words[words.length - 1] ?? "") : "";
  return `${first[0] ?? ""}${last[0] ?? ""}`.toUpperCase();
}

/**
 * Who has a card. An agent wears its own face; a person never does, because the Turno face is the
 * mark of an agent: a person has their photo if there is one, and their initials if not.
 */
export function AssigneeAvatar({
  assignee,
  size = 20,
}: {
  assignee: Pick<Assignee, "kind" | "id" | "name" | "imageUrl">;
  size?: number;
}) {
  // Same rule as a Bot's face: a person's photo may live on the computer, and the page may not be
  // served by it. Above and below the returns, because the hook order cannot depend on `kind`.
  const remoteImage = useMacImage(assignee.imageUrl);
  if (assignee.kind === "agent")
    return <ChannelAvatar participantIds={[assignee.id]} size={size} />;
  const shown = remoteImage ?? assignee.imageUrl;
  if (shown && remoteImage !== null)
    return (
      <img
        alt=""
        className="shrink-0 rounded-full object-cover"
        height={size}
        src={shown}
        width={size}
      />
    );
  return (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center rounded-full border border-border bg-muted font-medium text-foreground"
      data-person-avatar=""
      style={{
        // 10 px at the card's 20 px: at 8 the two letters were a smudge, above all in the dark.
        fontSize: Math.max(10, Math.round(size * 0.5)),
        height: size,
        width: size,
      }}
    >
      {initials(assignee.name)}
    </span>
  );
}
