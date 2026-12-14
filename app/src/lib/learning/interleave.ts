import type { VisibleChatItem } from "@/components/channels/chat-messages";
import type { LearningEvent } from "./events";

/** The event types the conversation draws. A proposal is not yet a skill and stays out. */
function drawn(event: LearningEvent): boolean {
  return (
    event.type === "memory.saved" ||
    event.type === "memory.updated" ||
    event.type === "skill.created"
  );
}

/** The message a turn starts on: the person's words or their attachments. */
function turnAnchor(item: VisibleChatItem): string | null {
  if (item.kind === "attachments") return item.id.replace(/:attachments$/, "");
  return item.kind === "text" && item.role === "user" ? item.id : null;
}

function isTurnStart(item: VisibleChatItem): boolean {
  return turnAnchor(item) !== null;
}

/**
 * Put each turn's learning at the end of that turn, after the Bot's answer.
 *
 * THE ANCHOR IS THE PERSON'S MESSAGE THE RUN ANSWERED, not the assistant message, which the feed
 * does not name. A turn is everything from that message to the message before the next person's;
 * the learning belongs at its end. The server records a skill created on approval with the proposal
 * run's anchor, so a skill learned in this turn appears here even when it was approved later.
 *
 * Events with no anchor (an old row, or a run whose snapshot had no message) go after the last turn,
 * in feed order. One item per turn, so two runs of the same turn do not draw two blocks.
 */
export function interleaveLearningEvents(
  items: readonly VisibleChatItem[],
  events: readonly LearningEvent[],
): VisibleChatItem[] {
  const byAnchor = new Map<string, LearningEvent[]>();
  const unanchored: LearningEvent[] = [];
  for (const event of events) {
    if (!drawn(event)) continue;
    const anchor = event.afterMessageId;
    if (!anchor) {
      unanchored.push(event);
      continue;
    }
    byAnchor.set(anchor, [...(byAnchor.get(anchor) ?? []), event]);
  }
  if (byAnchor.size === 0 && unanchored.length === 0) return [...items];

  /** Insert after this zero-based item index. */
  const inserts = new Map<number, LearningEvent[]>();
  const add = (after: number, group: readonly LearningEvent[]) => {
    if (group.length === 0) return;
    inserts.set(after, [...(inserts.get(after) ?? []), ...group]);
  };

  for (const [anchor, group] of byAnchor) {
    const start = items.findIndex((item) => turnAnchor(item) === anchor);
    if (start < 0) {
      add(items.length - 1, group);
      continue;
    }
    let end = start;
    for (let index = start + 1; index < items.length; index += 1) {
      if (isTurnStart(items[index] as VisibleChatItem)) break;
      end = index;
    }
    add(end, group);
  }
  add(items.length - 1, unanchored);

  const out = [...items];
  for (const after of [...inserts.keys()].sort((a, b) => b - a)) {
    const group = (inserts.get(after) ?? []).sort((a, b) => a.seq - b.seq);
    out.splice(after + 1, 0, {
      kind: "learning",
      id: `learning:${after}:${group[0]?.afterMessageId ?? "end"}`,
      events: group,
    });
  }
  return out;
}
