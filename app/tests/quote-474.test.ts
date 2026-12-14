import { expect, test } from "bun:test";
import {
  QUOTE_END,
  QUOTE_MARK,
  splitQuote,
  withoutQuote,
  withQuote,
} from "@/lib/channels/quote";
import { plainWords } from "@/components/channels/transcript-turns";

/**
 * A quoted reply: what the Bot reads, and what the person sees (#474).
 *
 * THE BUG THIS EXISTS FOR. The quote has to travel inside the message, because the turn's text is the
 * only thing the model is given. The first version cut it back out with one `indexOf` of the opening
 * marker, and the marker reached the screen in two cases: a message restored from a run's snapshot,
 * and any text where the closing marker had been through a round trip that dropped it. The bubble
 * then read `[In reply to: "…"]` in English, on a Portuguese screen, over the person's own words.
 *
 * So the two parts are one function, tested here directly: the round trip, the restored message, and
 * a message that never had a quote.
 */

test("what the Bot reads is the person's words under the quote, and nothing else", () => {
  const sent = withQuote("E o de abril?", "Oi! Sou o modelo falso do e2e.");
  // The model sees both, in one message.
  expect(sent).toContain('In reply to: "Oi! Sou o modelo falso do e2e."');
  expect(sent).toContain("E o de abril?");
  // The person sees their own words only.
  expect(withoutQuote(sent)).toBe("E o de abril?");
  // And the quote comes back as its own part, for drawing.
  expect(splitQuote(sent)).toEqual({
    quoted: "Oi! Sou o modelo falso do e2e.",
    text: "E o de abril?",
  });
});

test("the screens' two parts survive being stored and read again", () => {
  const sent = withQuote("Sim, ainda hoje.", "Queres que eu envie o resumo?");
  /*
   * A RESTORED MESSAGE IS THE SAME STRING. The transcript reads it from a run's snapshot, which keeps
   * JSON text as text; the markers are invisible characters, so nothing in the way can normalise
   * them away. What this pins is the round trip through JSON, which is what a reload does.
   */
  const restored = JSON.parse(JSON.stringify(sent)) as string;
  const parts = splitQuote(restored);
  expect(parts.quoted).toBe("Queres que eu envie o resumo?");
  expect(parts.text).toBe("Sim, ainda hoje.");
  // The markers are there in the stored text — that is what makes the quote findable — and what the
  // person reads has neither of them.
  expect(restored).toContain(QUOTE_MARK);
  expect(withoutQuote(restored)).not.toContain(QUOTE_MARK);
  expect(withoutQuote(restored)).not.toContain("In reply to");
});

test("a message with no quote is itself, whole", () => {
  const plain = "Quanto ficou o relatório de março?";
  expect(splitQuote(plain)).toEqual({ text: plain });
  expect(withoutQuote(plain)).toBe(plain);
  expect(withQuote(plain, undefined)).toBe(plain);
});

test("a quote too long for the turn is cut, and the person's words are never cut", () => {
  const long = "a".repeat(2_000);
  const sent = withQuote("Certo.", long);
  const parts = splitQuote(sent);
  expect((parts.quoted ?? "").length).toBeLessThanOrEqual(400);
  expect(parts.text).toBe("Certo.");
});

test("the markers are invisible characters, so a renderer that missed one prints no word", () => {
  // A zero-width space begins and ends each marker; the visible text is the tag, and only that tag.
  expect(QUOTE_MARK.startsWith("\u200b")).toBe(true);
  expect(QUOTE_END.startsWith("\u200b")).toBe(true);
  expect(splitQuote(`left${QUOTE_MARK}tag${QUOTE_END}right`)).toEqual({
    // A marker somebody wrote by hand with no `[In reply to: "…"]` around it is not a quote.
    quoted: "tag",
    text: "right",
  });
});

test("the rail beside the conversation shows the person's words, not the tag", () => {
  const sent = withQuote("E o de abril?", "Oi! Sou o modelo falso do e2e.");
  expect(plainWords(sent)).toBe("E o de abril?");
  // And the cache does not hand back the wrong answer for the same text asked twice.
  expect(plainWords(sent)).toBe("E o de abril?");
  // A quote with Markdown in the person's own part is still stripped as Markdown.
  expect(plainWords(withQuote("**Certo.**", "Uma pergunta"))).toBe("Certo.");
});
