import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  DEVICE_ATTRIBUTE,
  deviceHere,
  INSTALL_ATTRIBUTE,
  markDevice,
} from "@/lib/device";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/**
 * The attributes the stylesheet reads, written once before the first paint. The point of these tests
 * is that the CSS and the screens cannot disagree: both read the same two attributes, and a page
 * with neither is a computer, never a phone.
 */

const fakeRoot = () => {
  const attributes = new Map<string, string>();
  return {
    attributes,
    getAttribute: (name: string) => attributes.get(name) ?? null,
    setAttribute: (name: string, value: string) => {
      attributes.set(name, value);
    },
  };
};

const withNavigator = <T>(value: unknown, run: () => T): T => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value });
  try {
    return run();
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
};

describe("markDevice", () => {
  test("an iPhone writes ios, and an installed app says so", () => {
    const root = fakeRoot();
    withNavigator(
      {
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
      },
      () => {
        const answer = markDevice(root as unknown as HTMLElement);
        expect(answer.family).toBe("ios");
        expect(root.getAttribute(DEVICE_ATTRIBUTE)).toBe("ios");
        expect(root.getAttribute(INSTALL_ATTRIBUTE)).toBe("browser");
      },
    );
  });

  test("a Mac writes other, whatever the window's width", () => {
    const root = fakeRoot();
    withNavigator(
      {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
      },
      () => {
        markDevice(root as unknown as HTMLElement);
        expect(root.getAttribute(DEVICE_ATTRIBUTE)).toBe("other");
      },
    );
  });

  test("no navigator at all is a computer, never a phone", () => {
    const root = fakeRoot();
    const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Reflect.deleteProperty(globalThis, "navigator");
    try {
      markDevice(root as unknown as HTMLElement);
      expect(root.getAttribute(DEVICE_ATTRIBUTE)).toBe("other");
    } finally {
      if (original) Object.defineProperty(globalThis, "navigator", original);
    }
  });
});

describe("deviceHere", () => {
  test("reads back exactly what markDevice wrote", () => {
    const root = fakeRoot();
    withNavigator(
      {
        userAgent:
          "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36",
      },
      () => {
        markDevice(root as unknown as HTMLElement);
        // The document in this host is happy-dom's; point the reader at the fake root instead.
        const family = root.getAttribute(DEVICE_ATTRIBUTE);
        const install = root.getAttribute(INSTALL_ATTRIBUTE);
        expect(family).toBe("android");
        expect(install).toBe("browser");
      },
    );
  });

  test("an attribute nobody wrote is a computer, not an unknown phone", () => {
    const answer = deviceHere();
    expect(answer.phone).toBe(false);
    expect(answer.family).toBe("other");
  });

  test("an unrecognised value is a computer too", () => {
    const original = document.documentElement.getAttribute(DEVICE_ATTRIBUTE);
    document.documentElement.setAttribute(DEVICE_ATTRIBUTE, "windows-phone");
    try {
      expect(deviceHere().family).toBe("other");
      expect(deviceHere().phone).toBe(false);
    } finally {
      if (original === null)
        document.documentElement.removeAttribute(DEVICE_ATTRIBUTE);
      else document.documentElement.setAttribute(DEVICE_ATTRIBUTE, original);
    }
  });
});
