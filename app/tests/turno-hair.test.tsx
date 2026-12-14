import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  chosenTurnoSeed,
  parseChosenTurnoSeed,
  turnoFaceParts,
} from "@/components/agents/bot-face-seed";
import { BotTurnoFace } from "@/components/agents/bot-turno-face";

const parts = {
  shape: "circle",
  expression: "calm",
  accessory: "glasses",
  color: "mint",
  hair: "coque",
  hairColor: "ruivo",
} as const;
test("turno3 round trips and rejects unrecognised values; turno2 stays unchanged", () => {
  const seed = chosenTurnoSeed(parts);
  expect(seed).toBe("turno3:circle:calm:glasses:mint:coque:ruivo");
  expect(parseChosenTurnoSeed(seed)).toEqual(parts);
  expect(parseChosenTurnoSeed(seed.replace("ruivo", "foo"))).toBeNull();
  const old = "turno2:circle:calm:glasses:mint";
  expect(chosenTurnoSeed(turnoFaceParts(old))).toBe(old);
});
test("hair and accessory render together and hair hides below 24px", () => {
  const seed = chosenTurnoSeed(parts);
  const render = (size: number) =>
    renderToStaticMarkup(<BotTurnoFace seed={seed} name="Lia" size={size} />);
  expect(render(32)).toContain('data-hair-layer="front"');
  expect(render(32)).toContain('data-hair-layer="back"');
  expect(render(23)).not.toContain("data-hair-layer");
});
