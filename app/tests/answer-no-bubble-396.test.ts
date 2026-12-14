import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * #396: the Bot's answer came back inside a bubble.
 *
 * The #375 transcript draws the answer as plain text (`variant="ghost"`: no background, no padding,
 * no radius) and the person's message as a pill. A rule of 11/11 listed the ghost answer beside the
 * pill and gave it a bubble colour, 6/12 px and a 14/4 radius, so the answer was boxed again.
 *
 * This file reads the stylesheet and fails if a rule puts a surface back on the answer. It does not
 * need a browser: the rule and the element it targets are both text.
 */
const css = readFileSync(
  join(import.meta.dir, "../src/styles/app-look.css"),
  "utf8",
);

/** The declarations of every rule whose selector targets the ghost answer. */
function ghostAnswerBlocks(): string[] {
  const blocks: string[] = [];
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  for (const match of css.matchAll(rule)) {
    const selector = (match[1] ?? "").replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (selector.includes("/*")) continue;
    if (!selector.includes('[data-slot="bubble"]')) continue;
    if (!selector.includes('[data-variant="ghost"]')) continue;
    if (!selector.includes('[data-align="start"]')) continue;
    blocks.push(match[2] ?? "");
  }
  return blocks;
}

/** A `prop: value` pair, comments stripped. */
function declarations(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of block.replace(/\/\*[\s\S]*?\*\//g, "").split(";")) {
    const at = line.indexOf(":");
    if (at < 0) continue;
    out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
}

test("the ghost answer is drawn with no surface at all", () => {
  const blocks = ghostAnswerBlocks();
  expect(blocks.length).toBeGreaterThan(0);
  for (const block of blocks) {
    const rules = declarations(block);
    // Nothing that makes a box: no fill, no border, no inset, no radius.
    expect(rules.background ?? "transparent").toBe("transparent");
    expect(rules["background-color"] ?? "transparent").toBe("transparent");
    expect(rules["border-radius"] ?? "0").toBe("0");
    expect(rules.padding ?? "0").toBe("0");
    expect(rules["padding-inline"] ?? "0").toBe("0");
    expect(rules["padding-block"] ?? "0").toBe("0");
    expect(rules["box-shadow"] ?? "none").toBe("none");
    expect(rules.border ?? "none").not.toContain("1px");
  }
});

test("the answer never takes the bot bubble colour", () => {
  const blocks = ghostAnswerBlocks();
  for (const block of blocks) expect(block).not.toContain("--app-bot-bubble");
});

test("the person's message keeps its pill", () => {
  const rules: string[] = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (match[1] ?? "").replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (
      selector.includes('[data-slot="bubble"]') &&
      selector.includes('[data-align="end"]')
    )
      rules.push(match[2] ?? "");
  }
  expect(rules.length).toBeGreaterThan(0);
  const pill = rules.map(declarations).find((r) => r["border-radius"]);
  expect(pill).toBeDefined();
  expect(pill!["border-radius"]).toContain("14px");
  expect(pill!.background).toBe("var(--app-user-bubble)");
});

test("no other rule in the skin puts a box around the answer", () => {
  // The transcript and its prose are the answer's own surface; the skin must not fill either.
  for (const slot of ["chat-transcript", "message", "chat-answer"]) {
    const pattern = new RegExp(
      `\\[data-slot="${slot}"\\][^{]*\\{([^}]*)\\}`,
      "g",
    );
    for (const match of css.matchAll(pattern)) {
      const rules = declarations(match[1] ?? "");
      expect(rules.background ?? "transparent").toBe("transparent");
    }
  }
});
