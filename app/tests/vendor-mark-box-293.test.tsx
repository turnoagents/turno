import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

/*
 * #293, lote 10. In a list of apps the initial of an app with no mark, and the Routines clock, were
 * drawn at their own width, narrower than a logo, so those rows' names started a few pixels to the
 * left of the rest (390 and 1440). Every fallback now fills the box the mark fills.
 */
mock.module("@/lib/marks", () => ({ markFor: vendoredMarkFor }));
const { VendorMark } = await import("@/components/plugins/vendor-mark");

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** The element a mark, an initial or the Routines clock is drawn as, with the box's classes. */
function box(view: ReturnType<typeof render>) {
  return view.container.firstElementChild as HTMLElement;
}

test("a mark, an initial, the Routines clock and a custom glyph all fill the same box", () => {
  const sizes = [
    <VendorMark id="gmail" key="g" name="Gmail" />,
    <VendorMark id="acme" key="a" name="Acme" />,
    <VendorMark id="routines" key="r" name="Routines" />,
    <VendorMark glyph={<i>x</i>} id="custom" key="c" name="Custom" />,
  ].map((mark) => {
    const view = render(mark);
    const el = box(view);
    const classes = el.getAttribute("class") ?? "";
    view.unmount();
    return classes;
  });
  for (const classes of sizes) expect(classes).toContain("size-5");
  // The fallbacks centre what they hold in that box; the mark is the box.
  for (const classes of sizes.slice(1)) {
    expect(classes).toContain("place-items-center");
    expect(classes).toContain("shrink-0");
  }
});

test("a caller's size is the box for all of them", () => {
  for (const id of ["gmail", "acme", "routines"]) {
    const view = render(<VendorMark className="size-6" id={id} name="X" />);
    const classes = box(view).getAttribute("class") ?? "";
    expect(classes, id).toContain("size-6");
    expect(classes, id).not.toContain("size-5");
    view.unmount();
  }
});
