/**
 * Which phone this is, and whether the page is running as an installed app.
 *
 * One answer for the browser and for the native app, because both ask the same question: should the
 * screen look like an iPhone, like an Android, or like a computer? The browser answers from what it
 * is allowed to know; the native app already knows, so `Platform.OS` is passed in rather than
 * guessed. Nothing here reads a screen size: a small window on a Mac is still a Mac (CEO, 15/11).
 *
 * WHY THE ORDER OF EVIDENCE. `navigator.userAgentData` is the modern, structured answer, but it is
 * Chromium's and answers nothing on Safari or Firefox — where `userAgent` is all there is. The
 * user-agent string is therefore a fallback and never preferred, and the platform from the
 * structured answer wins whenever it is present. `platform` alone does not separate an iPhone from
 * an iPad (both say "iOS" on browsers that do), so a coarse answer is refined by the string: a Mac
 * that reports itself as touch-capable is an iPad, which is the one case where "MacIntel" is a lie.
 *
 * WHAT THIS IS NOT. It is not a licence to sniff for features: every capability the screen uses
 * (`safe-area-inset`, `display-mode`) is tested by CSS, which cannot be wrong about the device. This
 * function is only for the decisions CSS cannot make — which home-screen instructions to show, and
 * which of the two visual languages to speak.
 */

/** The systems the app draws differently. "other" is every desktop and every system not covered. */
export type PlatformFamily = "ios" | "android" | "other";

/** How the page is running: in a tab, or opened from the home screen with no browser chrome. */
export type InstallState = "browser" | "installed";

export type DeviceAnswer = {
  family: PlatformFamily;
  install: InstallState;
  /** False on a computer, however the page was opened. The screens use this, not the width. */
  phone: boolean;
};

/** The parts of `navigator` this reads, so a test can hand it a plain object. */
export type NavigatorLike = {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  userAgentData?: {
    platform?: string;
    mobile?: boolean;
  };
};

/** What `window.matchMedia` answers: the DOM's own shape, so the browser needs no adapter. */
export type MediaAnswer = { matches: boolean };

export type DeviceInput = {
  /** The browser's own report; absent outside a browser. */
  navigator?: NavigatorLike | null;
  /** `window.matchMedia`, which answers the standalone question. Absent in some test hosts. */
  matchMedia?: ((query: string) => MediaAnswer) | null;
  /**
   * What the native app already knows, in Expo's own words (`Platform.OS`). When present it decides
   * the family outright: the native app cannot be lying about which system it was built for, and it
   * has no user agent to consult.
   */
  nativePlatform?: string | null;
};

const IPHONE_OR_IPAD = /iPhone|iPad|iPod/;
const ANDROID = /Android/;

/**
 * iPadOS 13 and later report a desktop Safari user agent, which on a Mac says "Macintosh". The one
 * thing that tells them apart is touch: a Mac has none. Every iPad reports at least one touch point
 * in Safari, so the pair (Mac platform, touch) is an iPad and nothing else is.
 */
function isTouchMac(navigator: NavigatorLike): boolean {
  return (
    /Macintosh|Mac OS X/.test(navigator.userAgent ?? "") &&
    (navigator.maxTouchPoints ?? 0) > 1
  );
}

function familyOf(navigator: NavigatorLike): PlatformFamily {
  const agent = navigator.userAgent ?? "";
  // The structured answer first: it names the platform without the string's historic noise.
  const structured = navigator.userAgentData?.platform?.toLowerCase();
  if (structured === "ios") return "ios";
  if (structured === "android") return "android";
  if (structured === "macos" || structured === "macintel") {
    return isTouchMac(navigator) ? "ios" : "other";
  }
  if (
    structured === "windows" ||
    structured === "linux" ||
    structured === "chrome os"
  ) {
    return "other";
  }
  // No structured answer (Safari, Firefox), or one this build does not know: the string decides.
  if (IPHONE_OR_IPAD.test(agent)) return "ios";
  if (ANDROID.test(agent)) return "android";
  if (isTouchMac(navigator)) return "ios";
  // `navigator.platform` is the last resort, and only for iOS: on Android it says "Linux armv8l",
  // which names the kernel rather than the system.
  if (/iPhone|iPad|iPod/.test(navigator.platform ?? "")) return "ios";
  return "other";
}

/**
 * Whether the page was opened from the home screen.
 *
 * Android and desktop Chromium answer `display-mode: standalone`; iOS answers `navigator.standalone`
 * on older versions and the same media query on newer ones, and an installed web app on iOS has no
 * browser chrome in either case. A saved-to-home-screen page on iOS also reports
 * `display-mode: fullscreen` in some versions, so both are read.
 */
function installOf(input: DeviceInput): InstallState {
  const standalone = (input.navigator as { standalone?: boolean } | null)
    ?.standalone;
  if (standalone === true) return "installed";
  const media = input.matchMedia;
  if (!media) return "browser";
  try {
    return media("(display-mode: standalone)").matches ||
      media("(display-mode: fullscreen)").matches ||
      media("(display-mode: minimal-ui)").matches
      ? "installed"
      : "browser";
  } catch {
    // A host whose matchMedia refuses the query is a browser; saying "installed" would hide the
    // way to install.
    return "browser";
  }
}

/** The one answer every screen reads. */
export function deviceOf(input: DeviceInput = {}): DeviceAnswer {
  const native = input.nativePlatform?.toLowerCase();
  if (native === "ios" || native === "android") {
    return { family: native, install: "installed", phone: true };
  }
  const navigator = input.navigator ?? null;
  if (!navigator) return { family: "other", install: "browser", phone: false };
  const family = familyOf(navigator);
  return {
    family,
    install: installOf(input),
    phone: family !== "other",
  };
}

/** The browser's report, or nothing when this is not a browser (the server, a test host). */
export function browserDeviceInput(): DeviceInput {
  if (typeof window === "undefined") return {};
  return {
    navigator: navigator as NavigatorLike,
    matchMedia:
      typeof window.matchMedia === "function"
        ? (query) => window.matchMedia(query)
        : null,
  };
}

/**
 * Which home-screen instructions a person needs, or null where there is nothing to install from:
 * a desktop browser shows a QR code instead, and that is the screen's business rather than this
 * function's.
 */
export function installHintFor(
  answer: DeviceAnswer,
): "ios" | "android" | "none" {
  if (answer.install === "installed") return "none";
  if (answer.family === "ios") return "ios";
  if (answer.family === "android") return "android";
  return "none";
}
