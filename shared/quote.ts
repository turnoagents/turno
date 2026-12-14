/**
 * A quoted reply, as it travels inside the message and as a person sees it (#474).
 *
 * WHY INSIDE THE MESSAGE. A Bot is told what the person answered through the turn's own text — there
 * is no second channel into the prompt — so the quote has to be part of the message that is sent.
 * What a person must NOT see is the sentence written for the model.
 *
 * TWO MARKERS, INVISIBLE CHARACTERS. A zero-width space on each side means a renderer that ever
 * forgot to cut one cannot print a stray word; the visible text between them is what the model reads.
 *
 * ONE COPY, IN `shared/`, because both sides cut it: the app draws the bubble from these parts, and
 * the server writes a conversation's preview, its search index and its sidebar rail from the same
 * text. The first version had the cutter only in the app, so every server-side reader of the message
 * printed `[In reply to: "…"]` — see the review of #474.
 */

export const QUOTE_MARK = "\u200b\u2063quote\u2063\u200b";
export const QUOTE_END = "\u200b\u2063endquote\u2063\u200b";

/** What a message says to the Bot: the quote, then the person's own words. */
export function withQuote(text: string, quoted: string | undefined): string {
  if (!quoted) return text;
  // Normalised and cut short, so a long quote cannot push the person's own message out of the way.
  const said = quoted.replace(/\s+/g, " ").trim().slice(0, 400);
  return `${QUOTE_MARK}[In reply to: "${said}"]\n\n${QUOTE_END}${text}`;
}

/**
 * The two parts of a message, for whoever reads it: the quoted words, and what the person wrote.
 *
 * A message with no quote is `{ text }` and nothing else, so the common path pays one `indexOf` and
 * no allocation.
 */
export function splitQuote(value: string): { quoted?: string; text: string } {
  const start = value.indexOf(QUOTE_MARK);
  if (start === -1) return { text: value };
  const end = value.indexOf(QUOTE_END, start);
  if (end === -1) return { text: value };
  const raw = value.slice(start + QUOTE_MARK.length, end).trim();
  const said = raw.replace(/^\[In reply to:\s*"/, "").replace(/"\]$/, "");
  return {
    quoted: said || undefined,
    text: value.slice(end + QUOTE_END.length).trimStart(),
  };
}

/**
 * A message's words as a person reads them: the quote, if there is one, taken back out.
 *
 * THIS IS WHAT EVERY READER OF A MESSAGE'S TEXT MUST USE — a preview in the list, the search index,
 * a notification, an automatic title, the copy button, the rail beside the conversation. The quote
 * is for the Bot; it is not part of what was said.
 */
export function withoutQuote(text: string): string {
  return splitQuote(text).text;
}
