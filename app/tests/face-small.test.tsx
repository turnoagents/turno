import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  BotTurnoFace,
  discColor,
  onDisc,
} from "@/components/agents/bot-turno-face";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/*
 * A Bot is the Platform's face at every size. Below 24 px the six-head family does not fit — brows
 * land on the eyes, the foot of the "t" crosses the smile and the badge covers a corner — so those
 * sizes get the same disc with only its two eyes and its smile. What is here is what a person can
 * tell apart at 14 px, and it is still the Bot's own colour.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(async () => {
  cleanup();
  // This file switches the shared instance to pt-BR mid-test; put it back for the next one.
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** Every size a caller in the app actually asks for below the family's floor. */
const SMALL = [12, 14, 16, 18, 20, 22];

const lum = (hex: string) => {
  const c = (at: number) => {
    const v = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * c(1) + 0.7152 * c(3) + 0.0722 * c(5);
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test("a small avatar is the agent's face, not a coloured dot", () => {
  for (const size of SMALL) {
    const view = render(
      <AbstractAvatar name="Knowledge" seed="knowledge" size={size} />,
    );
    const face = view.container.querySelector("[data-face=turno]");
    expect(face).not.toBeNull();
    expect(face?.getAttribute("data-size")).toBe("tiny");
    expect(face?.getAttribute("height")).toBe(String(size));
    view.unmount();
  }
});

test("the small face is the family's drawing scaled: same head and same accessory, no noise", () => {
  const seed = "turno2:egg:bright:glasses:teal";
  const small = render(<BotTurnoFace name="a" seed={seed} size={16} />);
  const full = render(<BotTurnoFace name="a" seed={seed} size={64} />);
  const tiny = small.container.querySelector(
    '[data-testid="bot-turno-face"]',
  ) as HTMLElement;
  const big = full.container.querySelector(
    '[data-testid="bot-turno-face"]',
  ) as HTMLElement;
  const geometry = (html: string | undefined) =>
    (html ?? "").replaceAll(/stroke-width="[^"]*"/g, "");

  expect(tiny.getAttribute("data-size")).toBe("tiny");
  // The head (egg) and the glasses are the same drawing at both sizes.
  expect(geometry(tiny.querySelector(".turno-face-disc")?.innerHTML)).toBe(
    geometry(big.querySelector(".turno-face-disc")?.innerHTML),
  );
  expect(geometry(tiny.querySelector(".turno-face-accessory")?.innerHTML)).toBe(
    geometry(big.querySelector(".turno-face-accessory")?.innerHTML),
  );
  // The family's "t" stays above the bar.
  expect(tiny.querySelector('path[d*="M12 27.5 H27"]')).not.toBeNull();
  // Only the details that turn into noise at 16 px are gone.
  expect(tiny.querySelector(".turno-face-brow")).toBeNull();
  expect(tiny.querySelector("[data-hair-layer]")).toBeNull();
  expect(tiny.querySelector(".turno-face-spark")).toBeNull();
  expect(tiny.querySelector(".turno-face-dots, .turno-face-ring")).toBeNull();
});

test("a face with no accessory and a dot expression keeps the same eyes at 16 px", () => {
  const seed = "turno2:circle:calm:none:teal";
  const small = render(<BotTurnoFace name="a" seed={seed} size={16} />);
  const full = render(<BotTurnoFace name="a" seed={seed} size={64} />);
  const tiny = small.container.querySelector(
    '[data-testid="bot-turno-face"]',
  ) as HTMLElement;
  const big = full.container.querySelector(
    '[data-testid="bot-turno-face"]',
  ) as HTMLElement;
  const clean = (html: string | undefined) =>
    (html ?? "").replaceAll(/stroke-width="[^"]*"/g, "");
  expect(clean(tiny.querySelector(".turno-face-eyeg")?.innerHTML)).toBe(
    clean(big.querySelector(".turno-face-eyeg")?.innerHTML),
  );
  expect(tiny.querySelector(".turno-face-accessory")).toBeNull();
});

test("the small face is the same colour as the agent's full face", () => {
  const full = render(<BotTurnoFace name="a" seed="knowledge" size={32} />);
  const bigHead = full.container.querySelector(
    "[data-face=turno] .turno-face-disc > *",
  );
  cleanup();

  const small = render(<BotTurnoFace name="a" seed="knowledge" size={16} />);
  const smallHead = small.container.querySelector(
    "[data-face=turno] .turno-face-disc > *",
  );
  expect(smallHead?.getAttribute("fill")).toBe(bigHead?.getAttribute("fill"));
  expect(smallHead?.getAttribute("fill")).toBe(discColor("knowledge"));
});

test("the eyes and the smile hold against every disc colour", () => {
  for (const seed of ["knowledge", "ada", "stable", "risk-analyst"]) {
    const disc = discColor(seed);
    expect(contrast(disc, onDisc(disc))).toBeGreaterThanOrEqual(4.5);
  }
});

test("a picture of its own still wins at a small size", () => {
  const view = render(
    <AbstractAvatar
      imageUrl="https://example.test/face.png"
      name="Knowledge"
      seed="knowledge"
      size={16}
    />,
  );
  expect(view.container.querySelector("[data-face=turno]")).toBeNull();
  expect(view.container.querySelector("img")?.getAttribute("src")).toBe(
    "https://example.test/face.png",
  );
});

test("a small face announces the agent's name and its state, as the big one does", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = render(
    <BotTurnoFace name="Pesquisador" seed="knowledge" size={18} state="done" />,
  );
  expect(view.getByRole("img").getAttribute("aria-label")).toBe(
    "Pesquisador, concluiu",
  );
  cleanup();

  const decorative = render(
    <BotTurnoFace
      decorative
      name="Pesquisador"
      seed="knowledge"
      size={18}
      state="working"
    />,
  );
  const face = decorative.getByTestId("bot-turno-face");
  expect(face.getAttribute("aria-hidden")).toBe("true");
  expect(face.getAttribute("role")).toBeNull();
  expect(face.getAttribute("aria-label")).toBeNull();
});

test("the family is untouched at its own floor: 24 px still draws brows, feet and badges", () => {
  const view = render(
    <BotTurnoFace name="a" seed="stable" size={24} state="waiting" />,
  );
  const face = view.getByTestId("bot-turno-face");
  expect(face.getAttribute("data-size")).toBe("small");
  expect(face.querySelectorAll(".turno-face-eye")).toHaveLength(2);
  expect(
    face.querySelector(".turno-face-dots, .turno-face-ring"),
  ).not.toBeNull();
});
