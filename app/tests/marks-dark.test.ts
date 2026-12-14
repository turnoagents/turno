import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  darkSvgOf,
  INVERT_ON_DARK,
  PALE_ON_LIGHT,
} from "../src/lib/marks-dark";

/*
 * #318: every one-colour mark in shared/marks is visible in the dark theme without a box around it.
 * Three ways, by what the file is: `currentColor` (a mask in the text colour), a fixed near-black
 * drawing (its own `-dark.svg`, the same shape in white), or a picture of black ink (inverted).
 * Anything with colours of its own keeps them, so the owner's colours and shapes are untouched.
 */
const dir = join(import.meta.dir, "../../shared/marks");
const all = readdirSync(dir).filter((file) => file.endsWith(".svg"));
const lights = all.filter((file) => !file.endsWith("-dark.svg"));
const read = (file: string) => readFileSync(join(dir, file), "utf8");
const id = (file: string) => file.replace(/\.svg$/, "");

/** The drawing's geometry and everything that is not ink: the file with its paints stripped. */
const shape = (svg: string) =>
  svg
    .replace(/\b(?:fill|stroke)\s*=\s*(["']).*?\1/gi, "")
    .replace(/<svg fill="#ffffff"/i, "<svg")
    .replace(/\s+/g, " ");

test("every fixed near-black vector mark has a dark version that is exactly its derivation", () => {
  const derived = lights.filter((file) => darkSvgOf(read(file)) !== null);
  expect(derived.length).toBeGreaterThan(15);
  for (const file of derived) {
    const dark = `${id(file)}-dark.svg`;
    expect(all, `${id(file)} needs ${dark}`).toContain(dark);
    // The file on disk is what the script derives: regenerate with `bun app/scripts/marks-dark.ts`.
    expect(read(dark), dark).toBe(darkSvgOf(read(file)) as string);
  }
});

test("a dark version never changes the shape, only the ink, and is white", () => {
  for (const dark of all.filter((file) => file.endsWith("-dark.svg"))) {
    const light = `${id(dark).replace(/-dark$/, "")}.svg`;
    expect(all, `${dark} has no light mark`).toContain(light);
    expect(shape(read(dark)), dark).toBe(shape(read(light)));
    for (const paint of read(dark).matchAll(
      /\b(?:fill|stroke)\s*=\s*(["'])(.*?)\1/gi,
    )) {
      const value = (paint[2] as string).trim().toLowerCase();
      expect(["none", "#ffffff"], `${dark}: ${value}`).toContain(value);
    }
  }
});

test("no dark version exists for a mark that does not need one", () => {
  for (const dark of all.filter((file) => file.endsWith("-dark.svg")))
    expect(
      darkSvgOf(read(`${id(dark).replace(/-dark$/, "")}.svg`)),
      dark,
    ).not.toBeNull();
});

test("a mark with colours of its own, a gradient or a picture is never recoloured", () => {
  for (const file of [
    "kimi.svg",
    "huggingface.svg",
    "langgraph.svg",
    "slack.svg",
    "gmail.svg",
  ])
    expect(darkSvgOf(read(file)), file).toBeNull();
  // A PNG inside the SVG is a picture, not ink.
  for (const file of lights.filter((f) => /<image\b/i.test(read(f))))
    expect(darkSvgOf(read(file)), file).toBeNull();
  // A currentColor mark follows the text and needs no file.
  expect(darkSvgOf(read("openai.svg"))).toBeNull();
  expect(darkSvgOf(read("opencode.svg"))).toBeNull();
});

test("the OpenCode mark is the one the owner publishes and reads in both themes", () => {
  // `currentColor`: the app draws it as a mask in the text colour, so it is white on dark.
  expect(read("opencode.svg")).toContain("currentColor");
});

test("the marks handled by name are real files of the kind they are said to be", () => {
  for (const name of INVERT_ON_DARK) {
    expect(lights, name).toContain(`${name}.svg`);
    expect(read(`${name}.svg`), name).toMatch(/<image\b/i);
    expect(all, `${name} is inverted, so it has no -dark file`).not.toContain(
      `${name}-dark.svg`,
    );
  }
  for (const name of PALE_ON_LIGHT)
    expect(lights, name).toContain(`${name}.svg`);
});
