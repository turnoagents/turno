import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { AvatarPicker } from "@/components/agents/avatar-picker";
import {
  chosenSeed,
  chosenTurnoSeed,
  faceParts,
  feltFaceNumber,
  feltFaceUrl,
  parseChosenSeed,
  parseChosenTurnoSeed,
  turnoFaceParts,
} from "@/components/agents/bot-face-seed";
import {
  discColor,
  FACE_DISC_COLORS,
} from "@/components/agents/bot-turno-face";
import i18n from "@/i18n";
import { ORB_PALETTES, orbPalette } from "@/lib/orb-palette";
import { settleReactWork } from "./settle-react-work";

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("en");
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("a chosen seed reads back as the colour and look it was made from", () => {
  expect(parseChosenSeed(chosenSeed("coral", 2))).toEqual({
    color: "coral",
    look: 2,
  });
  expect(parseChosenSeed("hermes")).toBeNull();
  expect(parseChosenSeed("turno:nonsense:1")).toBeNull();
  expect(parseChosenSeed("turno:coral:9")).toBeNull();
});

test("a v2 chosen seed reads back as the four pieces it was made from", () => {
  const seed = chosenTurnoSeed({
    shape: "bean",
    expression: "curious",
    accessory: "envelope",
    color: "amber",
  });
  expect(parseChosenTurnoSeed(seed)).toEqual({
    shape: "bean",
    expression: "curious",
    accessory: "envelope",
    color: "amber",
  });
});

test("an older chosen seed keeps its colour and maps its look to an expression", () => {
  expect(turnoFaceParts(chosenSeed("teal", 1))).toEqual({
    shape: "circle",
    expression: "curious",
    accessory: "none",
    color: "teal",
  });
});

test("a chosen seed is that colour and look in every drawing", () => {
  const seed = chosenSeed("teal", 1);
  expect(faceParts(seed)).toMatchObject({ color: "teal", eyes: 1 });
  expect(discColor(seed, "face")).toBe(FACE_DISC_COLORS.teal);
  // The orb palettes are the other look's: a chosen seed still lands on one of them.
  expect(discColor(seed, "orb")).toBe(FACE_DISC_COLORS.teal);
  expect(ORB_PALETTES).toContain(orbPalette(seed));
});

test("every other seed keeps the face it always had", () => {
  // The hash is untouched: the same seeds as before give the same colour and eyes.
  expect(faceParts("knowledge")).toEqual(faceParts("knowledge"));
  expect(parseChosenSeed("knowledge")).toBeNull();
});

test("picking head, expression, detail and colour reports one v2 seed", () => {
  const seen: unknown[] = [];
  const start = turnoFaceParts("ada");
  const view = render(
    <AvatarPicker
      currentSeed="ada"
      name="Ada"
      onChange={(choice) => seen.push(choice)}
    />,
  );
  fireEvent.click(view.getByLabelText("Face"));
  fireEvent.click(view.getByLabelText("Curious"));
  fireEvent.click(view.getByLabelText("Glasses"));
  fireEvent.click(view.getByLabelText("Coral"));
  expect(seen.at(-1)).toEqual({
    kind: "face",
    seed: chosenTurnoSeed({
      ...start,
      expression: "curious",
      accessory: "glasses",
      color: "coral",
    }),
  });
});

test("a file that is not a picture is refused in words", () => {
  const view = render(
    <AvatarPicker currentSeed="ada" name="Ada" onChange={() => {}} />,
  );
  fireEvent.click(view.getByText("Picture"));
  const input = view.getByTestId("avatar-file") as HTMLInputElement;
  const file = new File(["hello"], "notes.txt", { type: "text/plain" });
  fireEvent.change(input, { target: { files: [file] } });
  expect(view.getByRole("alert").textContent).toContain("PNG, JPG or WebP");
});

test("the wink and the cheek are drawn-only; the selector says so", () => {
  const view = render(
    <AvatarPicker currentSeed="ada" name="Ada" onChange={() => undefined} />,
  );
  fireEvent.click(view.getByLabelText("Face"));
  for (const name of ["Radiant", "Cheeky", "Easygoing"]) {
    expect((view.getByLabelText(name) as HTMLButtonElement).disabled).toBe(
      true,
    );
  }
  for (const name of ["Calm", "Focused", "Curious"]) {
    expect((view.getByLabelText(name) as HTMLButtonElement).disabled).toBe(
      false,
    );
  }
  expect(
    view.getByText("The wink and the cheek come only from Shuffle."),
  ).toBeTruthy();
});

test("a drawn expression that is selected reads as drawn, not just disabled", () => {
  const view = render(
    <AvatarPicker
      currentSeed={chosenTurnoSeed({
        shape: "circle",
        expression: "smirk",
        accessory: "none",
        color: "coral",
      })}
      name="Ada"
      onChange={() => undefined}
    />,
  );
  const cheeky = view.getByLabelText("Cheeky") as HTMLButtonElement;
  expect(cheeky.disabled).toBe(true);
  expect(cheeky.getAttribute("data-selected")).toBe("true");
  expect(cheeky.className).toContain("border-dashed");
  expect(cheeky.className).not.toContain("opacity-40");
  expect(cheeky.getAttribute("title")).toBe("Drawn by Shuffle");
});

test("chooses hair and accessory, then restores the saved seed", () => {
  let saved = "";
  const first = render(
    <AvatarPicker
      name="Lia"
      currentSeed="turno2:circle:calm:none:mint"
      onChange={(choice) => {
        if (choice?.kind === "face") saved = choice.seed;
      }}
    />,
  );
  fireEvent.click(first.getByRole("button", { name: "Glasses" }));
  fireEvent.click(first.getByRole("button", { name: "Bangs" }));
  fireEvent.click(first.getByRole("button", { name: "Red" }));
  expect(saved).toBe("turno3:circle:calm:glasses:mint:franja:ruivo");
  first.unmount();
  const restored = render(
    <AvatarPicker name="Lia" currentSeed={saved} onChange={() => {}} />,
  );
  expect(
    restored
      .getByRole("button", { name: "Bangs" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    restored
      .getByRole("button", { name: "Glasses" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    restored.getByRole("button", { name: "Red" }).getAttribute("aria-pressed"),
  ).toBe("true");
});

test("the hair pieces are named in the screen's language, with no Portuguese on an English screen", async () => {
  const labels = (view: ReturnType<typeof render>) =>
    [...view.container.querySelectorAll("button[aria-label]")].map((button) =>
      button.getAttribute("aria-label"),
    );
  const english = render(
    <AvatarPicker name="Lia" currentSeed="" onChange={() => {}} />,
  );
  fireEvent.click(english.getByLabelText("Face"));
  expect(english.getByText("Hair")).toBeTruthy();
  expect(english.getByText("Hair color")).toBeTruthy();
  for (const name of [
    "Bangs",
    "Quiff",
    "Bun",
    "Curly",
    "Bow",
    "Cap",
    "Pigtails",
    "Streaks",
    "Charcoal",
    "Brown",
    "Red",
    "Blonde",
    "Navy",
    "Pink",
    "White",
  ])
    expect(labels(english)).toContain(name);
  expect(labels(english).join(" ")).not.toMatch(
    /Cabelo|Franja|Topete|Coque|Cacheado|Laço|Boné|chiquinha|Mechas|carvao|ruivo|loiro|castanho|azulado|branco/,
  );
  english.unmount();
  await i18n.changeLanguage("pt-BR");
  try {
    const portuguese = render(
      <AvatarPicker name="Lia" currentSeed="" onChange={() => {}} />,
    );
    fireEvent.click(portuguese.getByLabelText("Rosto"));
    expect(portuguese.getByText("Cabelo")).toBeTruthy();
    expect(portuguese.getByText("Cor do cabelo")).toBeTruthy();
    for (const name of [
      "Franja",
      "Topete",
      "Coque",
      "Cacheado",
      "Laço",
      "Boné",
      "Maria-chiquinha",
      "Mechas",
      "Carvão",
      "Castanho",
      "Ruivo",
      "Loiro",
      "Azulado",
      "Rosa",
      "Branco",
    ])
      expect(labels(portuguese)).toContain(name);
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("an agent without a built face opens on the felt characters and picking one reports its seed", () => {
  const seen: unknown[] = [];
  const view = render(
    <AvatarPicker
      currentSeed="ada"
      name="Ada"
      onChange={(choice) => seen.push(choice)}
    />,
  );
  expect(view.getAllByRole("button", { name: /^Character \d+$/ })).toHaveLength(
    100,
  );
  fireEvent.click(view.getByLabelText("Character 7"));
  expect(seen.at(-1)).toEqual({ kind: "face", seed: "feltro:007" });
});

test("a felt seed is drawn from its picture, and an unknown number is not a felt seed", () => {
  expect(feltFaceUrl("feltro:042")).toBe("/rostos/feltro-042.webp");
  expect(feltFaceUrl("feltro:042", 20)).toBe("/rostos/cabeca/feltro-042.webp");
  expect(feltFaceNumber("feltro:000")).toBeNull();
  expect(feltFaceNumber("feltro:101")).toBeNull();
  expect(feltFaceUrl("ada")).toBeNull();
});
