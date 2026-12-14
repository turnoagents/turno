import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
} from "@tabler/icons-react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { SidebarProvider } from "@/components/ui/sidebar";

/**
 * The sidebar toggle shows the icon of what the click will do. Open: the panel goes left
 * (IconLayoutSidebarLeftCollapse). Closed: the panel comes back from the left edge
 * (IconLayoutSidebarLeftExpand). It was always the collapse glyph, so the closed state pointed the
 * wrong way. Tabler adds no name to the svg, so the test compares the drawn paths with the paths of
 * each icon rendered on its own.
 *
 * The toggle only draws while the sidebar is closed on a desktop window, or on mobile where it
 * always draws. The mobile case is used so both states are visible.
 */

/** The drawn paths of an icon, without its size or class, so two renders compare by shape. */
function drawing(Icon: typeof IconLayoutSidebarLeftCollapse): string {
  const { container, unmount } = render(<Icon />);
  const markup = container.querySelector("svg")?.innerHTML ?? "";
  unmount();
  return markup;
}
let COLLAPSE = "";
let EXPAND = "";

/** The drawing inside the toggle's svg, for comparison with the two above. */
function drawnIcon(container: HTMLElement): string {
  return container.querySelector("button svg")?.innerHTML ?? "";
}

beforeAll(() => {
  GlobalRegistrator.register();
  COLLAPSE = drawing(IconLayoutSidebarLeftCollapse);
  EXPAND = drawing(IconLayoutSidebarLeftExpand);
});

afterEach(() => {
  cleanup();
  window.innerWidth = 1024;
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

function renderToggle(width: number) {
  window.innerWidth = width;
  const view = render(
    <SidebarProvider>
      <SidebarToggle />
    </SidebarProvider>,
  );
  return view;
}

test("on mobile, with the sidebar closed, the toggle shows the expand icon and says Show sidebar", () => {
  const { container, getByRole } = renderToggle(390);
  const button = getByRole("button", { name: /sidebar/i });
  expect(button.getAttribute("aria-label")).toBe("Show sidebar");
  expect(drawnIcon(container)).toBe(EXPAND);
  expect(EXPAND).not.toBe(COLLAPSE);
});

test("on mobile, after opening the sidebar, the toggle shows the collapse icon and says Hide sidebar", () => {
  const { container, getByRole } = renderToggle(390);
  act(() => {
    fireEvent.click(getByRole("button", { name: /sidebar/i }));
  });
  const button = getByRole("button", { name: /sidebar/i });
  expect(button.getAttribute("aria-label")).toBe("Hide sidebar");
  expect(drawnIcon(container)).toBe(COLLAPSE);
});
