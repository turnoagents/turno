import { beforeEach, expect, test } from "bun:test";
import { MAX_MATH_FORMULA_CHARS } from "@openbot/shared/interactive-chat";
import i18n from "@/i18n";
import { sanitizeSurface } from "@/lib/copilot/a2ui-sanitize";

/**
 * #107: a component the catalog does not know must not take the whole surface with it.
 *
 * The SDK draws "Part of this UI couldn't be shown." in English and drops everything — including the
 * valid pieces beside it — because the operation it was given names a component it cannot resolve.
 * The surface is rewritten before it reaches the SDK: an unknown component becomes a notice in the
 * person's language, and everything valid stays exactly where it was.
 *
 * The notice's shape is the CEO's, through Atlas (15/11): ONE per surface, no component name, no
 * error colour, one short human sentence, with a light information mark.
 */

/*
 * THE NOTICE IS A SENTENCE IN THE PERSON'S LANGUAGE, so this file reads the i18n instance the app
 * shares. Bun walks every test file into one process, and the files that check pt-BR switch it and
 * switch it back; one that leaves it elsewhere, or a run that starts on the Turno default, made the
 * English expectations here fail for a reason that had nothing to do with the sanitizer. Pinned per
 * test rather than once, which is what the other files that read these sentences do.
 */
beforeEach(async () => {
  await i18n.changeLanguage("en");
});

const surface = (
  components: Record<string, unknown>[],
  rejected: { index: number; reason: string }[] = [],
) => ({
  surfaceId: "s1",
  target: "chat",
  catalogId: "turno/ui@1",
  status: "ready",
  rejected,
  operations: [
    {
      version: "1.0",
      createSurface: {
        surfaceId: "s1",
        catalogId: "turno/ui@1",
        dataModel: {},
      },
    },
    { version: "1.0", updateComponents: { surfaceId: "s1", components } },
  ],
});

/** The components of the surface's update operation, by id. */
function componentsOf(content: unknown) {
  const operations = (content as { operations: Record<string, unknown>[] })
    .operations;
  const update = operations[1] as {
    updateComponents: { components: Record<string, unknown>[] };
  };
  return update.updateComponents.components;
}

function byId(content: unknown) {
  return new Map(componentsOf(content).map((entry) => [entry.id, entry]));
}

/** Every sentence the notice draws, as the person reads them. */
function noticeSentences(content: unknown): string[] {
  return componentsOf(content)
    .filter((entry) => entry.component === "Caption")
    .map((entry) => String(entry.text));
}

test("an unknown component becomes a notice, and the valid ones stay", () => {
  const content = surface([
    { id: "root", component: "Card", child: "body" },
    { id: "body", component: "Column", children: ["title", "broken"], gap: 3 },
    { id: "title", component: "Title", text: "Cartão com defeito", size: "lg" },
    { id: "broken", component: "NaoExiste", text: "Isto não devia aparecer" },
  ]);

  const { content: next, notices } = sanitizeSurface(content);
  const components = byId(next);

  // The valid title is untouched.
  expect(components.get("title")).toMatchObject({
    component: "Title",
    text: "Cartão com defeito",
  });
  // The unknown one keeps its place, as a component the catalog knows.
  expect(components.get("broken")).toMatchObject({
    id: "broken",
    component: "Row",
  });
  // The technical name is for the console and the tests, never for the screen.
  expect(notices).toHaveLength(1);
  expect(notices[0]).toContain("NaoExiste");
});

test("the sentence names no component and is not coloured as an error", () => {
  const content = surface([{ id: "broken", component: "NaoExiste" }]);
  const { content: next } = sanitizeSurface(content);
  const components = componentsOf(next);
  const sentence = components.find((entry) => entry.component === "Caption");

  expect(sentence?.text).toBe("Part of this answer couldn't be shown.");
  // No technical name on screen: neither the component's nor the server's English reason.
  expect(String(sentence?.text)).not.toContain("NaoExiste");
  expect(String(sentence?.text)).not.toContain("unknown component");
  // Muted, small: `tertiary` is `--muted-foreground` in OpenBot's theme, and a Caption is 12px.
  expect(sentence?.color).toBe("tertiary");
  // No red anywhere in what the notice draws.
  for (const entry of components) {
    expect(entry.color).not.toBe("danger");
  }
  // A light information mark beside the sentence, not a warning sign.
  const mark = components.find((entry) => entry.component === "Icon");
  expect(mark).toMatchObject({ name: "info", size: "sm", color: "tertiary" });
});

test("one notice per surface, however many components are broken", () => {
  const content = surface([
    { id: "body", component: "Column", children: ["t", "a", "b", "c"] },
    { id: "t", component: "Title", text: "Três defeitos" },
    { id: "a", component: "NaoExiste" },
    { id: "b", component: "OutroNao" },
    { id: "c", component: "TerceiroNao" },
  ]);

  const { content: next, notices } = sanitizeSurface(content);

  // Three replaced components, and the console still learns about all three.
  expect(notices).toHaveLength(3);
  // On screen: one sentence.
  expect(noticeSentences(next)).toEqual([
    "Part of this answer couldn't be shown.",
  ]);
  // The others keep their place, quietly, so no parent points at a node that is gone.
  const components = byId(next);
  expect(components.get("b")).toMatchObject({ id: "b", component: "Box" });
  expect(components.get("c")).toMatchObject({ id: "c", component: "Box" });
});

test("a surface that is broken end to end shows the notice in its own place", () => {
  /*
   * Nothing valid is left. The first broken node is the root, so the notice is what takes the
   * surface's place — there is no card drawn around it, and nothing to read as an empty shell.
   */
  const content = surface([
    { id: "root", component: "NaoExiste" },
    { id: "child", component: "TambemNao" },
  ]);
  const { content: next } = sanitizeSurface(content);
  const root = byId(next).get("root");
  expect(root).toMatchObject({ component: "Row", role: "note" });
  expect(noticeSentences(next)).toHaveLength(1);
  // No Card, Column or Title survived to be drawn beside it.
  const drawn = componentsOf(next).map((entry) => entry.component);
  expect(drawn).not.toContain("Card");
});

test("a known component is left exactly as it came", () => {
  const content = surface([
    { id: "root", component: "Card", child: "body" },
    { id: "body", component: "Table", columns: ["Sala"], rows: [["Ipê"]] },
  ]);
  const { content: next, notices } = sanitizeSurface(content);
  expect(notices).toEqual([]);
  expect(next).toEqual(content);
});

test("the server's English reason never reaches the screen", () => {
  const content = {
    ...surface([{ id: "broken", component: "NaoExiste" }]),
    rejected: [{ index: 1, reason: 'unknown component "NaoExiste"' }],
  };
  const { content: next, notices } = sanitizeSurface(content);
  expect(notices[0]).toContain("NaoExiste");
  expect(notices[0]).not.toContain("unknown component");
  expect(noticeSentences(next)[0]).not.toContain("unknown component");
});

test("a surface with nothing wrong is the same object, so nothing re-renders", () => {
  const content = surface([{ id: "root", component: "Card", child: "body" }]);
  const { content: next } = sanitizeSurface(content);
  expect(next).toBe(content);
});

test("an oversized Math formula is capped and left one character over the limit for the raw-text fallback", () => {
  const content = surface([
    { id: "math", component: "Math", formula: "x".repeat(100_000) },
  ]);
  const { content: next, notices } = sanitizeSurface(content);
  const math = byId(next).get("math") as { formula: string } | undefined;
  expect(math?.formula.length).toBe(MAX_MATH_FORMULA_CHARS + 1);
  expect(math?.formula.endsWith("…")).toBe(true);
  expect(math?.formula.length).toBeLessThan(1_000);
  expect(notices.join(" ")).toContain("truncated formula");
});

test("the standard Math `value` is capped like `formula`", () => {
  const content = surface([
    { id: "math", component: "Math", value: "y".repeat(100_000) },
  ]);
  const { content: next, notices } = sanitizeSurface(content);
  const math = byId(next).get("math") as { value: string } | undefined;
  expect(math?.value.length).toBe(MAX_MATH_FORMULA_CHARS + 1);
  expect(math?.value.endsWith("…")).toBe(true);
  expect(notices.join(" ")).toContain("truncated formula");
});
