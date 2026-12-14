import { openingOf } from "@/lib/voice/cut";

/** How much of a name a delete question quotes before it is cut. */
const NAME_LIMIT = 60;

/**
 * A delete dialog's question, as the catalog key and the values it takes, so the person reads it in
 * their own language: the name is a value, never part of the key.
 */
export type DeleteQuestion = { key: string; values: Record<string, string> };

/**
 * The question a delete dialog asks, naming the thing by what its own page and list call it.
 *
 * `fallback` is asked when there is no name to quote, such as a conversation nobody has used yet: it
 * is a key of its own, which names the kind of thing being deleted.
 *
 * THE NAME, NOT A DESCRIPTION OF IT. A routine's dialog asked about "the routine scheduled Every
 * day at 9:00" while the row beside it was called "Owl facts": the question named the wrong thing,
 * and a person deleting the wrong row would have read it as the one they meant.
 *
 * Ported from CopilotKit/OpenBot, #1563 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
 */
export function deleteQuestion(name: string, fallback: string): DeleteQuestion {
  const trimmed = name.trim();
  if (!trimmed) return { key: fallback, values: {} };
  const shown =
    trimmed.length > NAME_LIMIT
      ? `${openingOf(trimmed, NAME_LIMIT).trimEnd()}…`
      : trimmed;
  return { key: "Delete “{{name}}”?", values: { name: shown } };
}
