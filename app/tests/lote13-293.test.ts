import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/*
 * #293, lote 13. The "waiting" badge of the agent's face pulses a ring (`turno-face-ring`, scale 1
 * to 1.9). A CSS transform on an SVG element is measured from the SVG's own corner unless the
 * element says otherwise, so the ring grew away from the badge, drifted right across the avatar and
 * sat behind the first words of the agent's title ("Vendas e propostas") on the agent's page at 390.
 * Every other animated part of the face already scales from its own centre.
 */
const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

test("the waiting badge's pulse ring scales from its own centre, like the rest of the face", () => {
  const rule = css.match(/([^{}]*\.turno-face-ring[^{}]*)\{([^}]*)\}/g) ?? [];
  const centred = rule.find(
    (block) =>
      block.includes("transform-box: fill-box") &&
      block.includes("transform-origin: center"),
  );
  expect(centred).toBeTruthy();
  expect(centred).toContain(".turno-face .turno-face-ring");
});
