import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { SelectionToolbar } from "@/components/pages/selection-toolbar";
import { settleReactWork } from "./settle-react-work";

/**
 * Sentinel fixes for the Selection Toolbar (#786); the page's own form is in pages-figma-774.test.tsx:
 * - Item 4 (P2, #786): SelectionToolbar closes on scroll (including inner scroll containers),
 *   Escape, and outside pointerdown, and cleans up listeners on unmount.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function ToolbarHarness() {
  const containerRef = useRef<HTMLDivElement>(null);
  return (
    <div>
      <button data-testid="outside" type="button">
        Outside
      </button>
      <div
        data-testid="scroll-box"
        ref={containerRef}
        style={{ overflow: "auto" }}
      >
        <div data-page-block-id="blk-1">
          <p data-testid="selectable">Texto selecionável da página</p>
        </div>
        <SelectionToolbar
          containerRef={containerRef}
          locale="pt-BR"
          targetKind="page_block"
        />
      </div>
    </div>
  );
}

function selectTextIn(element: HTMLElement) {
  const textNode = element.firstChild;
  if (!textNode) throw new Error("missing text node");
  const range = document.createRange();
  range.selectNodeContents(textNode);
  range.getBoundingClientRect = () =>
    ({
      left: 20,
      top: 40,
      right: 120,
      bottom: 60,
      width: 100,
      height: 20,
      x: 20,
      y: 40,
      toJSON: () => ({}),
    }) as DOMRect;
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
}

test("SelectionToolbar closes on inner container scroll, Escape, and outside pointerdown (#786)", async () => {
  const view = render(<ToolbarHarness />);
  const target = view.getByTestId("selectable");

  // 1. Scroll on inner scroll container closes toolbar
  selectTextIn(target);
  expect(await view.findByRole("toolbar")).toBeTruthy();
  fireEvent.scroll(view.getByTestId("scroll-box"));
  await waitFor(() => expect(view.queryByRole("toolbar")).toBeNull());

  // 2. Escape closes toolbar
  selectTextIn(target);
  expect(await view.findByRole("toolbar")).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(view.queryByRole("toolbar")).toBeNull());

  // 3. Outside pointerdown closes toolbar
  selectTextIn(target);
  expect(await view.findByRole("toolbar")).toBeTruthy();
  fireEvent.pointerDown(view.getByTestId("outside"));
  await waitFor(() => expect(view.queryByRole("toolbar")).toBeNull());
});
