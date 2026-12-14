import { describe, expect, test } from "bun:test";
import { BOARD_TEMPLATES } from "@openbot/shared/boards";

describe("app/boards templates & integration contract (#789)", () => {
  test("exposes all five collaborative board templates in pt-BR and en", () => {
    const ids = BOARD_TEMPLATES.map((t) => t.id);
    expect(ids).toEqual([
      "brainstorm",
      "retrospective",
      "process_map",
      "weekly_plan",
      "flow",
    ]);
    expect(BOARD_TEMPLATES[0]?.name["pt-BR"]).toBe("Brainstorm");
    expect(BOARD_TEMPLATES[1]?.name["pt-BR"]).toBe("Retrospectiva");
    expect(BOARD_TEMPLATES[2]?.name["pt-BR"]).toBe("Mapa de processo");
    expect(BOARD_TEMPLATES[3]?.name["pt-BR"]).toBe("Planejamento da semana");
    expect(BOARD_TEMPLATES[4]?.name["pt-BR"]).toBe("Fluxo");
    expect(BOARD_TEMPLATES[4]?.name.en).toBe("Flow");
  });
});
