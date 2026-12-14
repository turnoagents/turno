import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { KeepHyphenated } from "@/components/ui/keep-hyphenated";

/*
 * #293, lote 14. The agent page's description broke "e-mails" into "e-" and "mails" at the end of a
 * line. A hyphenated word is held on one line; the text is not changed.
 */
beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

test("a hyphenated word is held together and the text stays the same", () => {
  const text = "Cuida de propostas, follow-ups e e-mails comerciais.";
  const view = render(<p>{<KeepHyphenated>{text}</KeepHyphenated>}</p>);
  expect(view.container.textContent).toBe(text);
  const held = [
    ...view.container.querySelectorAll("span.whitespace-nowrap"),
  ].map((el) => el.textContent);
  expect(held).toEqual(["follow-ups", "e-mails"]);
});

test("a word with no hyphen between letters, a dash on its own, and a very long token are left to wrap", () => {
  const long = `${"a".repeat(14)}-${"b".repeat(14)}`;
  const text = `Plain words - and a dash, a-, -b and ${long}.`;
  const view = render(<p>{<KeepHyphenated>{text}</KeepHyphenated>}</p>);
  expect(view.container.textContent).toBe(text);
  expect(
    view.container.querySelectorAll("span.whitespace-nowrap"),
  ).toHaveLength(0);
});

test("text with no hyphenated word is one piece of text, as the plain string was", () => {
  const text = "Zzz role from the server";
  const view = render(
    <p>
      <KeepHyphenated>{text}</KeepHyphenated>
    </p>,
  );
  const nodes = [...(view.container.firstElementChild?.childNodes ?? [])];
  expect(nodes).toHaveLength(1);
  expect(nodes[0]?.textContent).toBe(text);
});
