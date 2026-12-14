import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { watchPhoneKeyboard } from "@/lib/phone-chrome";
import { settleReactWork } from "./settle-react-work";

/**
 * #486: the installed iPhone's keyboard, as `visualViewport` reports it.
 *
 * iOS keeps the layout viewport at its full height and slides the page, so the shell has to follow
 * the VISIBLE viewport while a conversation's composer is focused. These tests give the hook a fake
 * `visualViewport`: open, close, rotate, a stuck `offsetTop`, and a field outside the conversation,
 * which must not move the shell at all.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/**
 * The two properties and the two listeners the hook uses, without a real browser event target:
 * happy-dom's `Event` and Node's `EventTarget` disagree about what an event is, and the hook only
 * needs the callbacks.
 */
class FakeViewport {
  height = 844;
  offsetTop = 0;
  width = 390;
  private listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, listener: () => void) {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: () => void) {
    this.listeners.get(type)?.delete(listener);
  }

  resize(height: number, offsetTop = 0) {
    this.height = height;
    this.offsetTop = offsetTop;
    for (const listener of this.listeners.get("resize") ?? []) listener();
  }
}

let viewport: FakeViewport;
let stop: (() => void) | undefined;
let scrolled: Array<[number, number]> = [];

beforeAll(() => {
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    writable: true,
    value: 844,
  });
});

afterEach(() => {
  stop?.();
  stop = undefined;
  document.body.innerHTML = "";
  window.innerHeight = 844;
  window.history.pushState({}, "", "/");
  const root = document.documentElement;
  root.removeAttribute("data-device");
  root.removeAttribute("data-install");
  root.removeAttribute("data-phone-keyboard");
  root.style.removeProperty("--phone-vh");
  root.style.removeProperty("--phone-vv-top");
  // The own property goes; happy-dom's prototype answer, if any, is back.
  Reflect.deleteProperty(window, "visualViewport");
  Reflect.deleteProperty(window, "scrollTo");
  scrolled = [];
});

const installIphone = () => {
  document.documentElement.setAttribute("data-device", "ios");
  document.documentElement.setAttribute("data-install", "installed");
};

const at = (path: string) => window.history.pushState({}, "", path);

const field = (insideComposer = true) => {
  const holder = document.createElement("div");
  if (insideComposer) holder.setAttribute("data-slot", "composer");
  const input = document.createElement("input");
  input.setAttribute("aria-label", "Message");
  holder.append(input);
  document.body.append(holder);
  input.focus();
  return input;
};

const watch = () => {
  viewport = new FakeViewport();
  Object.defineProperty(window, "visualViewport", {
    configurable: true,
    value: viewport,
  });
  Object.defineProperty(window, "scrollTo", {
    configurable: true,
    value: (x: number, y: number) => {
      scrolled.push([x, y]);
    },
  });
  stop = watchPhoneKeyboard();
};

const frames = async () => {
  await new Promise<void>((resolve) =>
    window.requestAnimationFrame(() => resolve()),
  );
  await new Promise<void>((resolve) =>
    window.requestAnimationFrame(() => resolve()),
  );
};

const root = () => document.documentElement;
const opened = () => root().getAttribute("data-phone-keyboard") === "open";

test("a composer in a conversation pins the shell to the visible viewport", async () => {
  installIphone();
  at("/channel/conversation-1");
  field();
  watch();

  viewport.resize(500);
  await frames();

  expect(opened()).toBe(true);
  expect(root().style.getPropertyValue("--phone-vh")).toBe("500px");
  expect(root().style.getPropertyValue("--phone-vv-top")).toBe("0px");
});

test("an innerHeight that shrank with the keyboard still counts as open", async () => {
  Object.defineProperty(document.documentElement, "clientHeight", {
    configurable: true,
    value: 844,
  });

  installIphone();
  at("/channel/conversation-1");
  field();
  watch();

  window.innerHeight = 500;
  viewport.resize(500);
  await frames();

  expect(opened()).toBe(true);
  expect(root().style.getPropertyValue("--phone-vh")).toBe("500px");
  expect(root().style.getPropertyValue("--phone-vv-top")).toBe("0px");
  Reflect.deleteProperty(document.documentElement, "clientHeight");
});

test("closing clears the properties and puts the document back at the top", async () => {
  installIphone();
  at("/channel/conversation-1");
  field();
  watch();
  viewport.resize(500, 120);
  await frames();
  expect(opened()).toBe(true);

  viewport.resize(844, 120);
  await frames();

  expect(opened()).toBe(false);
  expect(root().style.getPropertyValue("--phone-vh")).toBe("");
  expect(root().style.getPropertyValue("--phone-vv-top")).toBe("");
  expect(scrolled).toContainEqual([0, 0]);
});

test("rotation is not a keyboard: the layout and the visible viewport change together", async () => {
  installIphone();
  at("/channel/conversation-1");
  field();
  watch();

  window.innerHeight = 390;
  viewport.resize(390);
  await frames();
  expect(opened()).toBe(false);

  viewport.resize(240);
  await frames();
  expect(opened()).toBe(true);
  expect(root().style.getPropertyValue("--phone-vh")).toBe("240px");
});

test("a stuck offsetTop is carried while open and forgotten on close", async () => {
  installIphone();
  at("/group/group-1");
  field();
  watch();

  viewport.resize(500, 120);
  await frames();
  expect(root().style.getPropertyValue("--phone-vv-top")).toBe("120px");

  viewport.resize(844, 120);
  await frames();
  expect(opened()).toBe(false);
  expect(root().style.getPropertyValue("--phone-vv-top")).toBe("");
});

test("a field outside the conversation does not move the shell", async () => {
  installIphone();
  at("/channel/conversation-1");
  field(false);
  watch();
  viewport.resize(500);
  await frames();
  expect(opened()).toBe(false);
});

test("the home composer shrinks the shell; a new conversation does not yet", async () => {
  installIphone();
  at("/");
  field();
  watch();
  viewport.resize(500);
  await frames();
  // The home list lives inside the shell; the keyboard must shorten it, not slide the page.
  expect(opened()).toBe(true);
  expect(root().style.getPropertyValue("--phone-vh")).toBe("500px");
  stop?.();
  stop = undefined;

  at("/channel/new");
  watch();
  viewport.resize(500);
  await frames();
  expect(opened()).toBe(false);
});

test("a person reading the last message stays there when the keyboard opens", async () => {
  installIphone();
  at("/channel/conversation-1");
  field();
  const scroller = document.createElement("div");
  scroller.setAttribute("data-slot", "message-scroller-viewport");
  Object.defineProperties(scroller, {
    scrollHeight: { configurable: true, value: 1000 },
    clientHeight: { configurable: true, value: 500 },
    scrollTop: { configurable: true, value: 500, writable: true },
  });
  document.body.append(scroller);
  watch();

  viewport.resize(500);
  await frames();

  expect(opened()).toBe(true);
  // At the end before the shell changed: after the next frame the last row is still at the end.
  expect(scroller.scrollTop).toBe(1000);
});

test("a person reading further up is not pulled to the end", async () => {
  installIphone();
  at("/channel/conversation-1");
  field();
  const scroller = document.createElement("div");
  scroller.setAttribute("data-slot", "message-scroller-viewport");
  Object.defineProperties(scroller, {
    scrollHeight: { configurable: true, value: 1000 },
    clientHeight: { configurable: true, value: 500 },
    scrollTop: { configurable: true, value: 100, writable: true },
  });
  document.body.append(scroller);
  watch();

  viewport.resize(500);
  await frames();

  expect(opened()).toBe(true);
  expect(scroller.scrollTop).toBe(100);
});

test("Android, an iPhone in a browser tab and a computer never listen", async () => {
  for (const [device, install] of [
    ["android", "installed"],
    ["ios", "browser"],
    ["other", "browser"],
  ] as const) {
    document.documentElement.setAttribute("data-device", device);
    document.documentElement.setAttribute("data-install", install);
    at("/channel/conversation-1");
    field();
    watch();
    viewport.resize(500);
    await frames();
    expect(opened(), `${device}/${install}`).toBe(false);
    stop?.();
    stop = undefined;
    document.body.innerHTML = "";
    root().removeAttribute("data-device");
    root().removeAttribute("data-install");
  }
});

test("stopping removes the listener and the state", async () => {
  installIphone();
  at("/channel/conversation-1");
  field();
  watch();
  viewport.resize(500);
  await frames();
  expect(opened()).toBe(true);

  stop?.();
  stop = undefined;
  expect(opened()).toBe(false);

  viewport.resize(844);
  await frames();
  expect(opened()).toBe(false);
});
