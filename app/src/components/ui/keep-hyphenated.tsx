/**
 * A browser may break a line after any hyphen, so "e-mails" ended one line with "e-" and began the
 * next with "mails". CSS has no switch for that (`hyphens: manual` only stops the browser adding
 * hyphens, not breaking at the ones in the text), so each hyphenated word is its own `nowrap` run.
 * The text itself is untouched: what is copied, searched and read aloud is the same string, and no
 * look-alike character stands in for the hyphen.
 *
 * Only words short enough to fit a line are held together: a very long hyphenated token (a URL, a
 * slug) must still be allowed to wrap, or it would run out of its box.
 *
 * The text between held words stays ONE piece of text, not a node per word, so a description with
 * no hyphenated word renders exactly as the plain string did.
 */
const MAX_HELD = 24;

export function KeepHyphenated({ children }: { children: string }) {
  const pieces: { text: string; held: boolean }[] = [];
  for (const part of children.split(/(\s+)/)) {
    const held = part.length <= MAX_HELD && /\p{L}-\p{L}/u.test(part);
    const last = pieces[pieces.length - 1];
    if (!held && last && !last.held) last.text += part;
    else pieces.push({ text: part, held });
  }
  return (
    <>
      {pieces.map((piece, index) =>
        piece.held ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces are positions in one string
          <span className="whitespace-nowrap" key={index}>
            {piece.text}
          </span>
        ) : (
          piece.text
        ),
      )}
    </>
  );
}
