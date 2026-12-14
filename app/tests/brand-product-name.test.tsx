import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ProviderIcon } from "@/components/brand/provider-icons";
import { brandText } from "@/i18n";
import { icons } from "@/lib/icons";

describe("the product's own name on screen", () => {
  test("a sentence written with the upstream name says the deployment's", () => {
    expect(brandText("OpenBot picks the right agent.", "Acme")).toBe(
      "Acme picks the right agent.",
    );
    expect(brandText("Back to OpenBot and OpenBot Desktop", "Acme")).toBe(
      "Back to Acme and Acme Desktop",
    );
  });

  test("the upstream name leaves every sentence alone", () => {
    expect(brandText("OpenBot picks the right agent.", "OpenBot")).toBe(
      "OpenBot picks the right agent.",
    );
  });

  test("translations and English sources use the configured product name once", () => {
    expect(brandText("OpenBot e Turno", "Turno Labs")).toBe(
      "Turno Labs e Turno Labs",
    );
  });
});

describe("icons", () => {
  test("every icon draws one svg at the app's stroke, with the app-icon class", () => {
    const all = Object.values(icons).flatMap((group) => Object.values(group));
    expect(all.length).toBeGreaterThan(20);
    for (const Glyph of all) {
      const html = renderToStaticMarkup(<Glyph size={20} />);
      expect(html.match(/<svg/g)?.length).toBe(1);
      expect(html).toContain("app-icon");
      expect(html).toContain('stroke-width="1.25"');
    }
  });

  test("a provider mark draws in the ink of its surroundings", () => {
    for (const provider of ["openai", "anthropic", "google"] as const) {
      const html = renderToStaticMarkup(<ProviderIcon provider={provider} />);
      expect(html).toContain('fill="currentColor"');
      expect(html).toContain("<path");
    }
  });
});

describe("the brand mark", () => {
  const {
    BrandMark,
    BrandLogotype,
    weightFor,
  } = require("@/components/brand/brand-mark");

  test("the mark is a t with its eyes, drawn in the brand tokens", () => {
    const html = renderToStaticMarkup(<BrandMark size={26} />);
    expect(html).toContain('class="brand-dot"');
    expect(html).toContain("var(--brand-ink)");
    expect(html).toContain("var(--brand-accent)");
    expect(html).toContain('data-presence="idle"');
    expect(html).not.toMatch(/#[0-9a-f]{3,6}/i);
  });

  test("the dot is larger in the 16 px drawing, so it cannot vanish", () => {
    const radius = (size: number) =>
      Number(
        renderToStaticMarkup(<BrandMark size={size} />).match(
          /class="brand-dot"[^>]*r="([\d.]+)"/,
        )?.[1] ??
          renderToStaticMarkup(<BrandMark size={size} />).match(
            /r="([\d.]+)"[^>]*class="brand-dot"/,
          )?.[1],
      );
    expect(weightFor(16)).toBe("fav");
    expect(weightFor(26)).toBe("rail");
    expect(weightFor(64)).toBe("full");
    expect(radius(16)).toBeGreaterThan(radius(26));
    expect(radius(26)).toBeGreaterThanOrEqual(radius(64));
  });

  test("the rail mark has the two eyes; the 16 px tab keeps the single dot", () => {
    const dots = (size: number) =>
      (
        renderToStaticMarkup(<BrandMark size={size} />).match(
          /class="brand-dot"/g,
        ) ?? []
      ).length;
    expect(dots(26)).toBe(2);
    expect(dots(16)).toBe(1);
  });

  test("working is a state of the mark, and the entrance is opt-in", () => {
    expect(renderToStaticMarkup(<BrandMark presence="working" />)).toContain(
      'data-presence="working"',
    );
    expect(renderToStaticMarkup(<BrandMark />)).not.toContain("data-enter");
    expect(renderToStaticMarkup(<BrandMark enter />)).toContain("data-enter");
  });

  test("the logotype is named for a screen reader and uses the tokens", () => {
    const html = renderToStaticMarkup(<BrandLogotype label="Turno" />);
    expect(html).toContain('aria-label="Turno"');
    expect(html).toContain("var(--brand-accent)");
  });

  test("every animation of the dot is behind no-preference, so reduced motion is still", () => {
    const css = require("node:fs").readFileSync(
      require("node:path").join(import.meta.dir, "../src/styles.css"),
      "utf8",
    );
    const start = css.indexOf("THE PRESENCE DOT");
    const block = css.slice(start, css.indexOf("/* ===== Turno faces"));
    const guarded = block.slice(
      block.indexOf("@media (prefers-reduced-motion: no-preference)"),
      block.indexOf("@keyframes brand-face-in"),
    );
    for (const rule of block.matchAll(/animation:/g)) {
      expect(guarded.length).toBeGreaterThan(0);
      expect(block.indexOf("animation:", rule.index)).toBeGreaterThan(
        block.indexOf("@media (prefers-reduced-motion: no-preference)"),
      );
    }
    expect(guarded).toContain("brand-pulse");
    expect(guarded).toContain("brand-blink");
    expect(guarded).toContain("brand-face-in");
    // A Bot's face is guarded the same way.
    const face = css.slice(css.indexOf("/* ===== Turno faces"));
    const faceGuarded = face.slice(
      face.indexOf("@media (prefers-reduced-motion: no-preference)"),
    );
    expect(faceGuarded).toContain("turno-face-blink");
    expect(faceGuarded).toContain("turno-face-glance");
  });

  test("the empresa package, the Platform's own, is called Turno", () => {
    const yaml = (name: string) =>
      require("node:fs").readFileSync(
        require("node:path").join(
          import.meta.dir,
          `../../examples/${name}/brand.yaml`,
        ),
        "utf8",
      );
    expect(yaml("empresa")).toContain("product_name: Turno");
  });
});
