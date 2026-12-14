import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  chosenTurnoSeed,
  firstRunTurnoSeed,
  parseChosenTurnoSeed,
  turnoFaceParts,
} from "@/components/agents/bot-face-seed";
import { BotTurnoFace } from "@/components/agents/bot-turno-face";
import { FirstRunFace } from "@/components/first-run/face";
import {
  ACCESSORY_IDS,
  EXPRESSION_IDS,
  FACE_COLOR_IDS,
  HEAD_IDS,
  STATE_EXPRESSIONS,
} from "@/components/agents/turno-face-art";

/*
 * The approved family: every combination of the six heads, six expressions, seven details and
 * eight colours draws; the 24 px band keeps the eye; a seed is stable; and an older
 * `turno:<color>:<look>` keeps its colour and circle.
 */

test("all 2,016 combinations draw the same Turno piece", () => {
  let count = 0;
  for (const shape of HEAD_IDS) {
    for (const expression of EXPRESSION_IDS) {
      for (const accessory of ACCESSORY_IDS) {
        for (const color of FACE_COLOR_IDS) {
          const seed = chosenTurnoSeed({ shape, expression, accessory, color });
          const html = renderToStaticMarkup(
            <BotTurnoFace name="Agente" seed={seed} size={40} />,
          );
          expect(html).toContain('data-family="turno2"');
          expect(html).toContain(`data-state="idle"`);
          count++;
        }
      }
    }
  }
  expect(count).toBe(2016);
});

test("at 24 px the eye is still drawn; only the fine details are hidden", () => {
  const html = renderToStaticMarkup(
    <BotTurnoFace name="Agente" seed="stable" size={24} />,
  );
  expect(html).toContain('data-size="small"');
  expect(html).toContain('class="turno-face-eye"');
  expect(html).not.toContain('class="turno-face-eye fine"');
});

test("the seed is stable and the v2 seed round-trips", () => {
  expect(turnoFaceParts("stable")).toEqual(turnoFaceParts("stable"));
  const parts = {
    shape: "cloud" as const,
    expression: "chill" as const,
    accessory: "grid" as const,
    color: "teal" as const,
  };
  expect(parseChosenTurnoSeed(chosenTurnoSeed(parts))).toEqual(parts);
});

test("old chosen faces keep their colour, circle and nearest expression", () => {
  expect(turnoFaceParts("turno:coral:0")).toEqual({
    shape: "circle",
    expression: "calm",
    accessory: "none",
    color: "coral",
  });
  expect(turnoFaceParts("turno:coral:1").expression).toBe("curious");
  expect(turnoFaceParts("turno:coral:2").expression).toBe("focus");
});

test("every state draws a face and a badge that names it", () => {
  for (const state of Object.keys(STATE_EXPRESSIONS)) {
    const html = renderToStaticMarkup(
      <BotTurnoFace
        name="Pesquisador"
        seed={chosenTurnoSeed({
          shape: "circle",
          expression: "calm",
          accessory: "none",
          color: "coral",
        })}
        size={40}
        state={state as keyof typeof STATE_EXPRESSIONS}
      />,
    );
    expect(html).toContain(`data-state="${state}"`);
    expect(html).toContain("Pesquisador");
    expect(html).toContain("turno-face-body");
  }
});

test("a first-run area gives the agent its detail and the name draws the head", () => {
  const details = {
    mail: "envelope",
    research: "glasses",
    writing: "pencil",
    sheets: "grid",
  } as const;
  for (const [area, accessory] of Object.entries(details)) {
    const parts = parseChosenTurnoSeed(
      firstRunTurnoSeed({
        name: "Agente",
        area,
        expression: "calm",
        color: "coral",
      }),
    );
    expect(parts?.accessory).toBe(accessory);
    expect(parts?.expression).toBe("calm");
    expect(parts?.color).toBe("coral");
  }
});

test("first run draws the same family inside the brand ring", () => {
  const ring = renderToStaticMarkup(<FirstRunFace mode="ring" gaze={1} />);
  expect(ring).toContain('data-mode="ring"');
  expect(ring).toContain('data-family="turno2"');
  const agent = renderToStaticMarkup(
    <FirstRunFace
      area="writing"
      gaze={0}
      label="Redator"
      mode="agent"
      seed={chosenTurnoSeed({
        shape: "egg",
        expression: "calm",
        accessory: "pencil",
        color: "amber",
      })}
    />,
  );
  expect(agent).toContain('data-mode="agent"');
  expect(agent).toContain('data-family="turno2"');
  expect(agent).toContain("Redator");
});

test("at 24 px a state still draws its badge shape", () => {
  const badges = {
    working: "turno-face-dots",
    waiting: 'fill="#f2b84b"',
    done: 'fill="#2fae6b"',
    error: 'fill="#e05a4b"',
  } as const;
  for (const [state, mark] of Object.entries(badges)) {
    const html = renderToStaticMarkup(
      <BotTurnoFace
        name="Agente"
        seed="stable"
        size={24}
        state={state as keyof typeof badges}
      />,
    );
    expect(html).toContain(`data-state="${state}"`);
    expect(html).toContain(mark);
    expect(html).toContain("turno-face-eye");
  }
});
