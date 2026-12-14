import { expect, test } from "bun:test";
import {
  fromZero,
  readableSeriesLabel,
  shortenCategory,
} from "@/lib/copilot/a2ui-chart";

/**
 * #108: a category label that does not fit is shortened, and the value it stands for is kept.
 */
test('"Semana 1" becomes "Sem. 1" when the room is a phone\'s', () => {
  expect(shortenCategory("Semana 1", 62)).toBe("Sem. 1");
});

test("a label that already fits is left alone", () => {
  // Six characters in a phone's cell: 62 px of room, three quarters of it is 7 characters' worth.
  expect(shortenCategory("Jan")).toBe("Jan");
  expect(shortenCategory("Semana")).toBe("Semana");
});

test("a label wider than its cell is shortened", () => {
  expect(shortenCategory("Semana", 40)).toBe("Sem.");
});

test("a single long word keeps a readable head", () => {
  expect(shortenCategory("Fevereiro")).toBe("Fev.");
});

test("a series key becomes a word a person reads", () => {
  /*
   * #109. The legend falls back to the field's own key, so `series: ["receita"]` drew "receita"
   * under the bars: lower-case, a programmer's name in a place a person reads.
   */
  expect(readableSeriesLabel("receita")).toBe("Receita");
  expect(readableSeriesLabel("total_bruto")).toBe("Total bruto");
  expect(readableSeriesLabel("valorMensal")).toBe("Valor mensal");
  // A label the model wrote to be read is never second-guessed.
  expect(readableSeriesLabel("R$ por semana")).toBe("R$ por semana");
});

test("bars and areas start at zero; lines keep auto; a minimum the agent set is kept", () => {
  type P = Parameters<typeof fromZero>[0];
  const bar = { chartType: "bar", data: [], xKey: "week" } as unknown as P;
  expect((fromZero(bar).yAxis as { min?: number }).min).toBe(0);
  const unset = { data: [], xKey: "week" } as unknown as P;
  expect((fromZero(unset).yAxis as { min?: number }).min).toBe(0);
  const area = { chartType: "area", data: [], xKey: "week" } as unknown as P;
  expect((fromZero(area).yAxis as { min?: number }).min).toBe(0);
  const line = { chartType: "line", data: [], xKey: "week" } as unknown as P;
  expect(fromZero(line).yAxis).toBeUndefined();
  const chosen = {
    chartType: "bar",
    data: [],
    xKey: "week",
    yAxis: { min: 5000, width: 80 },
  } as unknown as P;
  expect(fromZero(chosen).yAxis).toEqual({ min: 5000, width: 80 });
});
