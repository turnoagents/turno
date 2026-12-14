import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { I18nextProvider } from "react-i18next";
import i18n from "@/i18n";
import type { OfficeSpreadsheetSnapshot } from "@/lib/office/view";

let createUnitCalls = 0;
let disposeCalls = 0;

class FakeUniver {
  registerPlugin() {}
  createUnit() {
    createUnitCalls += 1;
  }
  __getInjector() {
    return {
      get: () => ({
        onCommandExecuted: () => ({ dispose() {} }),
        executeCommand: async () => true,
      }),
    };
  }
  dispose() {
    disposeCalls += 1;
  }
}

mock.module("@univerjs/core", () => ({
  BorderStyleTypes: { THIN: 1 },
  BorderType: { ALL: "all" },
  HorizontalAlign: { LEFT: 1, CENTER: 2, RIGHT: 3 },
  ICommandService: "ICommandService",
  LocaleType: { PT_BR: "ptBR", EN_US: "enUS" },
  Univer: FakeUniver,
  UniverInstanceType: { UNIVER_SHEET: 2 },
  VerticalAlign: { TOP: 1, MIDDLE: 2, BOTTOM: 3 },
  mergeLocales: (...args: unknown[]) => Object.assign({}, ...args),
}));

mock.module("@univerjs/core/facade", () => ({
  FUniver: {
    newAPI: () => ({
      Event: {},
      getActiveWorkbook: () => null,
      addEvent: () => ({ dispose() {} }),
    }),
  },
}));

mock.module("@univerjs/design/locale/en-US", () => ({ default: {} }));
mock.module("@univerjs/design/locale/pt-BR", () => ({ default: {} }));
mock.module("@univerjs/docs", () => ({ UniverDocsPlugin: class {} }));
mock.module("@univerjs/docs-ui", () => ({ UniverDocsUIPlugin: class {} }));
mock.module("@univerjs/docs-ui/locale/en-US", () => ({ default: {} }));
mock.module("@univerjs/docs-ui/locale/pt-BR", () => ({ default: {} }));
mock.module("@univerjs/engine-formula", () => ({
  UniverFormulaEnginePlugin: class {},
}));
mock.module("@univerjs/engine-render", () => ({
  UniverRenderEnginePlugin: class {},
}));
mock.module("@univerjs/sheets", () => ({ UniverSheetsPlugin: class {} }));
mock.module("@univerjs/sheets-filter", () => ({
  UniverSheetsFilterPlugin: class {},
}));
mock.module("@univerjs/sheets-filter-ui", () => ({
  UniverSheetsFilterUIPlugin: class {},
}));
mock.module("@univerjs/sheets-filter-ui/locale/en-US", () => ({ default: {} }));
mock.module("@univerjs/sheets-filter-ui/locale/pt-BR", () => ({ default: {} }));
mock.module("@univerjs/sheets-formula", () => ({
  UniverSheetsFormulaPlugin: class {},
}));
mock.module("@univerjs/sheets-formula-ui", () => ({
  UniverSheetsFormulaUIPlugin: class {},
}));
mock.module("@univerjs/sheets-formula-ui/locale/en-US", () => ({
  default: {},
}));
mock.module("@univerjs/sheets-formula-ui/locale/pt-BR", () => ({
  default: {},
}));
mock.module("@univerjs/sheets-numfmt", () => ({
  UniverSheetsNumfmtPlugin: class {},
}));
mock.module("@univerjs/sheets-numfmt-ui", () => ({
  UniverSheetsNumfmtUIPlugin: class {},
}));
mock.module("@univerjs/sheets-numfmt-ui/locale/en-US", () => ({ default: {} }));
mock.module("@univerjs/sheets-numfmt-ui/locale/pt-BR", () => ({ default: {} }));
mock.module("@univerjs/sheets-sort", () => ({
  UniverSheetsSortPlugin: class {},
}));
mock.module("@univerjs/sheets-sort-ui", () => ({
  UniverSheetsSortUIPlugin: class {},
}));
mock.module("@univerjs/sheets-sort-ui/locale/en-US", () => ({ default: {} }));
mock.module("@univerjs/sheets-sort-ui/locale/pt-BR", () => ({ default: {} }));
mock.module("@univerjs/sheets-ui", () => ({ UniverSheetsUIPlugin: class {} }));
mock.module("@univerjs/sheets-ui/locale/en-US", () => ({ default: {} }));
mock.module("@univerjs/sheets-ui/locale/pt-BR", () => ({ default: {} }));
mock.module("@univerjs/themes", () => ({ defaultTheme: { primary: {} } }));
mock.module("@univerjs/ui", () => ({ UniverUIPlugin: class {} }));
mock.module("@univerjs/ui/locale/en-US", () => ({ default: {} }));
mock.module("@univerjs/ui/locale/pt-BR", () => ({ default: {} }));
mock.module("@univerjs/sheets/facade", () => ({}));
mock.module("@univerjs/sheets-ui/facade", () => ({}));

const { default: UniverSheetEditor } = await import(
  "@/components/office/univer-sheet-editor"
);

beforeAll(() => {
  GlobalRegistrator.register();
});

afterEach(() => {
  cleanup();
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

describe("Task 100 — UniverSheetEditor does not recreate workbook on parent rerenders", () => {
  test("creates the Univer workbook exactly once when parent rerenders with new callbacks (e.g. opening Share modal)", () => {
    createUnitCalls = 0;
    disposeCalls = 0;

    const snapshot: OfficeSpreadsheetSnapshot = {
      kind: "xlsx",
      sheets: [{ name: "Resumo", rows: [["A", "1"]] }],
    };

    let triggerParentRerender!: () => void;

    function Host() {
      const [tick, setTick] = useState(0);
      triggerParentRerender = () => setTick((n) => n + 1);
      return (
        <I18nextProvider i18n={i18n}>
          <UniverSheetEditor
            currentUserId="user-1"
            docId="sheet-doc-100"
            locks={[]}
            onChange={() => {
              void tick;
            }}
            onSelectSheet={() => {
              void tick;
            }}
            provider={null}
            readOnly={false}
            snapshot={snapshot}
          />
        </I18nextProvider>
      );
    }

    const { rerender } = render(<Host />);
    expect(createUnitCalls).toBe(1);
    expect(disposeCalls).toBe(0);

    // Simulate parent rerenders right after opening (e.g. meQuery resolving, opening Share modal)
    act(() => {
      triggerParentRerender();
    });
    rerender(<Host />);
    act(() => {
      triggerParentRerender();
    });
    rerender(<Host />);

    expect(createUnitCalls).toBe(1);
    expect(disposeCalls).toBe(0);
  });
});
