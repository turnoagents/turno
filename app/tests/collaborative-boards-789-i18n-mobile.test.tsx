import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { emptyBoardDocument } from "@openbot/shared/boards";
import { cleanup, render } from "@testing-library/react";
import { BoardCanvas } from "@/components/boards/board-canvas";
import i18n from "@/i18n";

const appRoot = join(import.meta.dir, "..");
const boardFiles = [
  ...readdirSync(join(appRoot, "src/components/boards")).map((name) =>
    join(appRoot, "src/components/boards", name),
  ),
  join(appRoot, "src/components/routines/routine-flow-view.tsx"),
  join(appRoot, "src/lib/boards/queries.ts"),
  join(appRoot, "src/lib/boards/collab.ts"),
  join(
    appRoot,
    "src/routes/_authed/_app/projects_.$projectId_.boards.$boardId.tsx",
  ),
];

const ptBR = JSON.parse(
  readFileSync(join(appRoot, "src/i18n/locales/pt-BR.json"), "utf8"),
) as Record<string, string>;

describe("#789 strings", () => {
  test("every literal t() key in the board screens exists in pt-BR", () => {
    const used = new Set<string>();
    for (const file of boardFiles) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)+)"/g)) {
        used.add(JSON.parse(`"${match[1]}"`) as string);
      }
      for (const match of source.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)+)'/g)) {
        used.add(JSON.parse(`"${match[1]}"`) as string);
      }
    }
    expect(used.size).toBeGreaterThan(50);
    const missing = [...used].filter((key) => !(key in ptBR));
    expect(missing).toEqual([]);
  });

  test("the Portuguese catalogue has no duplicate keys", () => {
    const seen = new Map<string, number>();
    const duplicates: string[] = [];
    for (const [index, line] of readFileSync(
      join(appRoot, "src/i18n/locales/pt-BR.json"),
      "utf8",
    )
      .split("\n")
      .entries()) {
      const match = /^ {2}"((?:[^"\\]|\\.)+)":/.exec(line);
      if (!match) continue;
      const key = JSON.parse(`"${match[1]}"`) as string;
      const first = seen.get(key);
      if (first !== undefined)
        duplicates.push(`${key} (lines ${first + 1}, ${index + 1})`);
      else seen.set(key, index);
    }
    expect(duplicates).toEqual([]);
  });
});

describe("#789 mobile is read-only", () => {
  beforeAll(() => {
    GlobalRegistrator.register();
  });
  afterEach(() => {
    cleanup();
  });
  afterAll(async () => {
    await i18n.changeLanguage("en");
    GlobalRegistrator.unregister();
  });

  function atWidth(width: number) {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: width,
    });
    window.matchMedia = ((query: string) => ({
      matches: query.includes("767") ? width < 768 : false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      onchange: null,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }

  test("390 px hides the editing toolbar and says why", async () => {
    await i18n.changeLanguage("pt-BR");
    atWidth(390);
    const view = render(
      <BoardCanvas
        document={emptyBoardDocument()}
        onChangeDocument={() => undefined}
        title="Brainstorm"
        version={1}
      />,
    );
    expect(
      await view.findByText("No celular o quadro abre para ver e comentar."),
    ).toBeTruthy();
    expect(view.queryByText("Adicionar nó")).toBeNull();
    expect(view.queryByRole("toolbar")).toBeNull();
  });
});

describe("#789 wiring", () => {
  test("the board's Run now uses the routine screen's own mutation and route", () => {
    const panel = readFileSync(
      join(appRoot, "src/components/boards/board-panel.tsx"),
      "utf8",
    );
    const canvas = readFileSync(
      join(appRoot, "src/components/boards/board-canvas.tsx"),
      "utf8",
    );
    expect(panel).toContain("runRoutineNowMutationOptions");
    expect(panel).not.toContain("/api/routines/");
    expect(canvas).not.toContain("/api/routines/");
  });

  test("the conversation side canvas fetches React Flow and Yjs only when a board opens", () => {
    const source = readFileSync(
      join(appRoot, "src/components/channels/canvas-panel.tsx"),
      "utf8",
    );
    expect(source).toContain('import("@/components/boards/board-panel")');
    expect(source).not.toContain("import { BoardPanel } from");
    expect(source).toContain("<Suspense");
  });
});
