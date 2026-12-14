/**
 * How wide a conversation reads, and why.
 *
 * The transcript and the composer have to agree on this width, and before this note each carried its
 * own copy of `768px` — one in a class name, one in a comment — with no line saying why. Widened from
 * 768 (`max-w-3xl`) to 880 on the CEO's ask: in a wide window both the prose and the message being
 * written looked pinched, and the composer was worse still because its controls sat beside the editor
 * instead of under it.
 *
 * Widened again to 1120 on the CEO's ask (20/11, #365): "the bubbles further to the sides, not locked
 * to the width of the chat". On a wide window the 880 column left most of the pane empty and long
 * answers wrapped early. 1120 still fits a full line of a report and stays readable at `text-sm`;
 * a phone is unchanged (the column is `w-full` under it). The rail in the margin needs 64px each
 * side, so it appears from 1280px of pane up (the scroller's `@7xl`).
 *
 * WRITTEN AS A LITERAL CLASS AT EACH CALL SITE, not imported from here: Tailwind generates a class it
 * finds in the source, and `max-w-[${…}]` built at runtime generates nothing. This module exists so
 * the next person finds the number and the reason in one place; the two places that use it are
 * `chat-transcript.tsx` (`max-w-[1120px]`) and `conversation-view.tsx` (the same width plus the
 * composer's own padding).
 */
export const READING_COLUMN_PX = 1120;
