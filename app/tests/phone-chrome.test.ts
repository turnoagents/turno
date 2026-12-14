import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { resetScrollEdge, watchScrollEdge } from "@/lib/phone-chrome";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
afterEach(() => {
  document.body.innerHTML = "";
  const root = document.documentElement;
  root.removeAttribute("data-device");
  root.removeAttribute("data-install");
  root.removeAttribute("data-edge");
  root.style.removeProperty("--phone-collapse");
});

/**
 * The scroll edge: how far the content has gone under the glass bar. The stylesheet reads two things
 * on `<html>` — `--phone-collapse` (0 to 1) and `data-edge` — and these tests are what make sure
 * they are written when a page scrolls, and only for the scrollers that sit under the bar.
 */

const installIphone = () => {
  const root = document.documentElement;
  root.setAttribute("data-device", "ios");
  root.setAttribute("data-install", "installed");
};

const scroller = (slot: string, top: number) => {
  const element = document.createElement("div");
  element.setAttribute("data-slot", slot);
  document.body.append(element);
  element.scrollTop = top;
  element.dispatchEvent(new Event("scroll"));
  return element;
};

const collapse = () =>
  document.documentElement.style.getPropertyValue("--phone-collapse");

describe("watchScrollEdge", () => {
  test("a page scrolled past the large title is collapsed, and says it is under the glass", () => {
    installIphone();
    const stop = watchScrollEdge();
    scroller("page-scroller", 200);
    expect(Number(collapse())).toBe(1);
    expect(document.documentElement.getAttribute("data-edge")).toBe("scrolled");
    stop();
  });

  test("it is a fraction on the way there, not a switch", () => {
    installIphone();
    const stop = watchScrollEdge();
    scroller("page-scroller", 26);
    const value = Number(collapse());
    expect(value).toBeGreaterThan(0);
    expect(value).toBeLessThan(1);
    stop();
  });

  test("the transcript's scroller counts as well", () => {
    installIphone();
    const stop = watchScrollEdge();
    scroller("message-scroller-viewport", 100);
    expect(Number(collapse())).toBe(1);
    stop();
  });

  test("a list scrolling inside a card does not collapse the title", () => {
    installIphone();
    const stop = watchScrollEdge();
    scroller("some-inner-list", 500);
    expect(collapse()).toBe("");
    expect(document.documentElement.hasAttribute("data-edge")).toBe(false);
    stop();
  });

  test("back at the top, the title is back and the edge is gone", () => {
    installIphone();
    const stop = watchScrollEdge();
    const element = scroller("page-scroller", 200);
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll"));
    expect(Number(collapse())).toBe(0);
    expect(document.documentElement.hasAttribute("data-edge")).toBe(false);
    stop();
  });

  test("a computer and a browser tab never listen", () => {
    // No attributes at all: not an iPhone, not installed.
    const stop = watchScrollEdge();
    scroller("page-scroller", 200);
    expect(collapse()).toBe("");
    stop();
  });

  test("the iPhone in a browser tab does not listen either", () => {
    document.documentElement.setAttribute("data-device", "ios");
    document.documentElement.setAttribute("data-install", "browser");
    const stop = watchScrollEdge();
    scroller("page-scroller", 200);
    expect(collapse()).toBe("");
    stop();
  });

  test("stopping removes the listener", () => {
    installIphone();
    const stop = watchScrollEdge();
    stop();
    scroller("page-scroller", 200);
    expect(collapse()).toBe("");
  });
});

describe("resetScrollEdge", () => {
  test("a new page opens with its large title showing", () => {
    installIphone();
    const stop = watchScrollEdge();
    scroller("page-scroller", 200);
    resetScrollEdge();
    expect(Number(collapse())).toBe(0);
    expect(document.documentElement.hasAttribute("data-edge")).toBe(false);
    stop();
  });
});
