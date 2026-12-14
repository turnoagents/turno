import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  drawsOwnGround,
  svgDrawsOwnGround,
} from "@/components/marks/brand-mark";

/*
 * A MARK THAT DRAWS ITS OWN GROUND GETS NONE OF OURS (CEO 15/11, #130). WhatsApp and Telegram are
 * filled coloured discs, so the white tile that every coloured mark carried in dark mode showed as a
 * white SQUARE around a coloured circle — the loudest thing on Connections at night.
 *
 * These read the shipped files, because the rule is about the artwork, not about the vendor.
 */
// The same files the component draws, read from the repository so the test travels with it.
const marks = join(import.meta.dir, "../../shared/marks");
const read = (id: string) => readFileSync(join(marks, `${id}.svg`), "utf8");

/**
 * The same artwork AS THE BROWSER RECEIVES IT.
 *
 * Vite's `?inline` gives a `data:image/svg+xml,` URI whose body is percent-encoded and whose
 * attributes are re-quoted with SINGLE quotes. Reading the file from disk was the hole that let a
 * white square ship: the rule spelled `viewBox="` and matched the file only, so it answered true
 * here and false on the screen. This reproduces the browser's form so the two cannot disagree again.
 */
function asViteInlinesIt(svg: string): string {
  return `data:image/svg+xml,${svg
    .replace(/"/g, "'")
    .replace(/%/g, "%25")
    .replace(/</g, "%3c")
    .replace(/>/g, "%3e")
    .replace(/#/g, "%23")
    .replace(/ /g, "%20")}`;
}

describe("a mark's own ground", () => {
  test("the filled discs are recognised, and take no tile", () => {
    for (const id of ["whatsapp", "telegram"])
      expect({ id, own: svgDrawsOwnGround(read(id)) }).toEqual({
        id,
        own: true,
      });
  });

  test("the same discs are recognised in the form Vite inlines, which is what the screen sees", () => {
    for (const id of ["whatsapp", "telegram"]) {
      const uri = asViteInlinesIt(read(id));
      // The premise: the inlined form really does carry single-quoted attributes.
      expect(decodeURIComponent(uri.split(",")[1] ?? "")).toContain(
        "viewBox='",
      );
      expect({ id, own: drawsOwnGround(uri) }).toEqual({ id, own: true });
    }
  });

  test("a wordmark or glyph keeps the tile it needs to be seen on dark, inlined too", () => {
    for (const id of ["notion", "linear", "slack", "gmail"]) {
      expect({ id, own: svgDrawsOwnGround(read(id)) }).toEqual({
        id,
        own: false,
      });
      expect({ id, own: drawsOwnGround(asViteInlinesIt(read(id))) }).toEqual({
        id,
        own: false,
      });
    }
  });

  test("artwork that is not an SVG at all answers false rather than throwing", () => {
    expect(svgDrawsOwnGround("")).toBe(false);
    expect(svgDrawsOwnGround("<svg><rect/></svg>")).toBe(false);
  });
});
