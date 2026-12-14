import { describe, expect, test } from "bun:test";
import { watchWindowIdle } from "../src/lib/window-idle";

function makeFakeEnv() {
  const dataset: Record<string, string | undefined> = {};
  let hidden = false;
  let focused = true;
  const docTarget = new EventTarget();
  const winTarget = new EventTarget();

  const doc = {
    documentElement: { dataset },
    get hidden() {
      return hidden;
    },
    hasFocus: () => focused,
    addEventListener: docTarget.addEventListener.bind(docTarget),
    removeEventListener: docTarget.removeEventListener.bind(docTarget),
    dispatchEvent: docTarget.dispatchEvent.bind(docTarget),
  } as unknown as Document;

  const win = {
    addEventListener: winTarget.addEventListener.bind(winTarget),
    removeEventListener: winTarget.removeEventListener.bind(winTarget),
    dispatchEvent: winTarget.dispatchEvent.bind(winTarget),
  } as unknown as Window;

  return {
    doc,
    win,
    dataset,
    setHidden: (v: boolean) => {
      hidden = v;
    },
    setFocused: (v: boolean) => {
      focused = v;
    },
  };
}

describe("watchWindowIdle (#758)", () => {
  test("sets data-window-idle on blur and clears it on focus", () => {
    const { doc, win, dataset } = makeFakeEnv();
    const stop = watchWindowIdle(doc, win);
    try {
      expect(dataset.windowIdle).toBeUndefined();

      win.dispatchEvent(new Event("blur"));
      expect(dataset.windowIdle).toBe("true");

      win.dispatchEvent(new Event("focus"));
      expect(dataset.windowIdle).toBeUndefined();
    } finally {
      stop();
    }
  });

  test("sets data-window-idle when hidden and restores on visibilitychange", () => {
    const { doc, win, dataset, setHidden } = makeFakeEnv();
    const stop = watchWindowIdle(doc, win);
    try {
      expect(dataset.windowIdle).toBeUndefined();

      setHidden(true);
      doc.dispatchEvent(new Event("visibilitychange"));
      expect(dataset.windowIdle).toBe("true");

      setHidden(false);
      doc.dispatchEvent(new Event("visibilitychange"));
      expect(dataset.windowIdle).toBeUndefined();
    } finally {
      stop();
    }
  });
});
