import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import {
  BotTurnoFace,
  DISC_COLORS,
  discColor,
  FACE_DISC_COLORS,
  onDisc,
} from "@/components/agents/bot-turno-face";
import { BrandMark } from "@/components/brand/brand-mark";
import i18n from "@/i18n";
import { ORB_PALETTES } from "@/lib/orb-palette";
import { settleReactWork } from "./settle-react-work";

/*
 * A Bot's face in the Platform's drawing: a disc in the colour its seed picks, with the two eyes
 * above the bar. The Platform's own symbol is the same face as a ring, never a disc.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const SEEDS = ["knowledge", "risk-analyst", "expense-review", "ada", "bia"];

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

test("there is one disc colour per orb palette and per face colour, so an agent keeps its colour", () => {
  expect(DISC_COLORS).toHaveLength(ORB_PALETTES.length);
  expect(Object.keys(FACE_DISC_COLORS)).toHaveLength(8);
});

test("the disc colour is the colour the agent already has", () => {
  for (const seed of SEEDS) {
    expect(Object.values(FACE_DISC_COLORS)).toContain(discColor(seed, "face"));
    expect(DISC_COLORS).toContain(discColor(seed, "orb"));
  }
});

test("the same seed always draws the same face; renaming does not change it", () => {
  const draw = (name: string) => {
    const view = render(
      <BotTurnoFace name={name} seed="knowledge" size={32} />,
    );
    const html = view.container.innerHTML.replace(/aria-label="[^"]*"/, "");
    view.unmount();
    return html;
  };
  expect(draw("Knowledge")).toBe(draw("Renamed"));
});

test("Agents do not all look the same", () => {
  expect(
    new Set(SEEDS.map((seed) => discColor(seed))).size,
  ).toBeGreaterThanOrEqual(3);
});

test("the t and the dot hold against every disc colour", () => {
  for (const disc of [...DISC_COLORS, ...Object.values(FACE_DISC_COLORS)]) {
    expect(contrast(disc, onDisc(disc))).toBeGreaterThanOrEqual(4.5);
  }
});

test("is named once, by the agent's name", () => {
  const view = render(<BotTurnoFace name="Expense Review" seed="x" />);
  expect(view.getByRole("img").getAttribute("aria-label")).toBe(
    "Expense Review",
  );
});

test("a still agent blinks and glances from 32 px; a working one looks or pulses", () => {
  const motion = (size: number, state: "idle" | "working") => {
    const view = render(
      <BotTurnoFace name="a" seed="a" size={size} state={state} />,
    );
    const value = view.getByRole("img").getAttribute("data-motion");
    view.unmount();
    return value;
  };
  expect(motion(32, "idle")).toBe("idle");
  expect(motion(64, "idle")).toBe("idle");
  expect(motion(24, "idle")).toBeNull();
  expect(motion(32, "working")).toBe("look");
  expect(motion(64, "working")).toBe("look");
  expect(motion(24, "working")).toBe("pulse");
});

test("the face has two eyes above the bar, and no single halo", () => {
  const view = render(<BotTurnoFace name="a" seed="stable" size={32} />);
  const face = view.getByTestId("bot-turno-face");
  expect(face.querySelectorAll(".turno-face-eye")).toHaveLength(2);
  expect(face.querySelector(".turno-face-halo")).toBeNull();
});

test("the Platform's mark is a ring, and the opening plays once", () => {
  const view = render(<BrandMark enter presence="working" size={26} />);
  const mark = view.getByTestId("brand-mark");
  expect(mark.querySelector("circle")?.getAttribute("stroke")).toBe(
    "var(--brand-ink)",
  );
  expect(mark.hasAttribute("data-enter")).toBe(true);
  expect(mark.getAttribute("data-presence")).toBe("working");
});

test("each state is named for the screen reader, not only drawn", async () => {
  await i18n.changeLanguage("pt-BR");
  const labels = {
    working: "trabalhando",
    waiting: "esperando você",
    done: "concluiu",
    error: "com erro",
  } as const;
  for (const [state, label] of Object.entries(labels)) {
    const view = render(
      <BotTurnoFace
        name="Pesquisador"
        seed="stable"
        size={40}
        state={state as keyof typeof labels}
      />,
    );
    expect(view.getByRole("img").getAttribute("aria-label")).toBe(
      `Pesquisador, ${label}`,
    );
    view.unmount();
  }
  await i18n.changeLanguage("en");
});
