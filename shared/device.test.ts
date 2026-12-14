import { describe, expect, test } from "bun:test";
import {
  browserDeviceInput,
  type DeviceInput,
  deviceOf,
  installHintFor,
  type NavigatorLike,
} from "./device";

/**
 * The one function the two mobile screens read. Every case below is a real user agent string or a
 * real `Platform.OS`, because the failure this guards against is a phone being told it is a computer
 * and getting the wrong instructions for installing the app.
 */

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const IPAD_DESKTOP_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15";
const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const ANDROID_PHONE =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const answer = (input: DeviceInput) => deviceOf(input);
const phone = (agent: string, extra: Partial<NavigatorLike> = {}) =>
  answer({ navigator: { userAgent: agent, ...extra } });

const media = (matching: string[]) => (query: string) => ({
  matches: matching.includes(query),
});

describe("which phone", () => {
  test("an iPhone with only a user agent string", () => {
    expect(phone(IPHONE).family).toBe("ios");
    expect(phone(IPHONE).phone).toBe(true);
  });

  test("an Android phone", () => {
    expect(phone(ANDROID_PHONE).family).toBe("android");
  });

  test("a Mac is a computer, not a phone with a small window", () => {
    const mac = phone(MAC);
    expect(mac.family).toBe("other");
    expect(mac.phone).toBe(false);
  });

  test("Windows and Linux are computers", () => {
    expect(phone(WINDOWS).family).toBe("other");
    expect(
      phone(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
      ).family,
    ).toBe("other");
  });

  test("an iPad that reports a Mac user agent is an iPad, because it has touch", () => {
    expect(phone(IPAD_DESKTOP_AGENT, { maxTouchPoints: 5 }).family).toBe("ios");
    expect(phone(IPAD_DESKTOP_AGENT, { maxTouchPoints: 0 }).family).toBe(
      "other",
    );
  });

  test("the structured answer wins over the string when both are present", () => {
    expect(
      answer({
        navigator: {
          userAgent: ANDROID_PHONE,
          userAgentData: { platform: "iOS", mobile: true },
        },
      }).family,
    ).toBe("ios");
  });

  test("the structured answer names a platform the string does not", () => {
    expect(
      answer({
        navigator: {
          userAgent: "Mozilla/5.0",
          userAgentData: { platform: "Android", mobile: true },
        },
      }).family,
    ).toBe("android");
  });

  test("an unknown structured platform falls through to the string", () => {
    expect(
      answer({
        navigator: {
          userAgent: IPHONE,
          userAgentData: { platform: "Fuchsia" },
        },
      }).family,
    ).toBe("ios");
  });

  test("a Mac reporting touch through the structured answer is still an iPad", () => {
    expect(
      answer({
        navigator: {
          userAgent: IPAD_DESKTOP_AGENT,
          maxTouchPoints: 5,
          userAgentData: { platform: "macOS" },
        },
      }).family,
    ).toBe("ios");
  });

  test("no navigator at all, as on the server, is not a phone", () => {
    expect(answer({}).family).toBe("other");
    expect(answer({}).phone).toBe(false);
    expect(answer({ navigator: null }).phone).toBe(false);
  });

  test("the native app says which system it was built for, and that decides", () => {
    expect(answer({ nativePlatform: "ios" }).family).toBe("ios");
    expect(answer({ nativePlatform: "android" }).family).toBe("android");
    expect(answer({ nativePlatform: "ios" }).install).toBe("installed");
    expect(
      answer({ nativePlatform: "ios", navigator: { userAgent: ANDROID_PHONE } })
        .family,
    ).toBe("ios");
  });

  test("web and macOS are not the app's phones", () => {
    expect(answer({ nativePlatform: "web" }).phone).toBe(false);
    expect(answer({ nativePlatform: "macos" }).phone).toBe(false);
  });
});

describe("whether it is running as an installed app", () => {
  test("a tab in a browser is not installed", () => {
    expect(
      answer({ navigator: { userAgent: IPHONE }, matchMedia: media([]) })
        .install,
    ).toBe("browser");
  });

  test("standalone, fullscreen and minimal-ui all count as installed", () => {
    for (const query of [
      "(display-mode: standalone)",
      "(display-mode: fullscreen)",
      "(display-mode: minimal-ui)",
    ]) {
      expect(
        answer({ navigator: { userAgent: IPHONE }, matchMedia: media([query]) })
          .install,
      ).toBe("installed");
    }
  });

  test("iOS's own flag counts too", () => {
    expect(
      answer({
        navigator: { userAgent: IPHONE, standalone: true } as NavigatorLike,
      }).install,
    ).toBe("installed");
  });

  test("a host whose matchMedia throws is read as a browser, never as installed", () => {
    expect(
      answer({
        navigator: { userAgent: IPHONE },
        matchMedia: () => {
          throw new Error("refused");
        },
      }).install,
    ).toBe("browser");
  });

  test("no matchMedia at all is a browser", () => {
    expect(answer({ navigator: { userAgent: IPHONE } }).install).toBe(
      "browser",
    );
  });
});

describe("which installation screen", () => {
  test("an iPhone in a tab gets the home-screen steps", () => {
    expect(installHintFor(phone(IPHONE))).toBe("ios");
  });

  test("an Android phone in a tab gets the APK", () => {
    expect(installHintFor(phone(ANDROID_PHONE))).toBe("android");
  });

  test("a computer gets no phone instructions, because it gets a QR code instead", () => {
    expect(installHintFor(phone(MAC))).toBe("none");
  });

  test("an already installed app has nothing to install", () => {
    expect(
      installHintFor(
        answer({
          navigator: { userAgent: IPHONE },
          matchMedia: media(["(display-mode: standalone)"]),
        }),
      ),
    ).toBe("none");
  });
});

describe("reading the browser it runs in", () => {
  test("outside a browser there is nothing to read", () => {
    expect(browserDeviceInput()).toEqual({});
  });
});
