/**
 * The switches a computer's own Chromium starts with.
 *
 * Its own module, free of the `playwright` import `profiles.ts` carries, so the switches a browser is
 * started with — the sandbox, the language, the automation signals, the filter's features — can be
 * read by a test without loading a browser driver that is not installed where the tests run.
 */
import { localeLaunchArgs } from "./locale";
import { PLAYWRIGHT_DISABLED_FEATURES } from "./person-launch";

/**
 * Playwright's own disabled features, and AcceptCHFrame, for every browser that reaches the network
 * through the egress filter: a Bot's, and a person's on the live screen.
 *
 * WHY. Such a browser is given the filter with the Bot in its proxy credentials, and a Playwright
 * browser given proxy credentials answers the proxy's challenge itself, through DevTools request
 * interception, so every request it makes is intercepted. Google (www.google.com and
 * accounts.google.com) sends an HTTP/2 ACCEPT_CH frame while the connection is set up, asking for
 * client hints; Chromium then aborts the page's request and restarts it with those hints, and under
 * Playwright's interception the restarted request is never sent. Measured on this filter with
 * Playwright 1.62.1's Chromium: the main-frame request for https://www.google.com/ ends ERR_ABORTED
 * at "connected" and no second one follows, so the page waited until the navigation timed out,
 * while Bing and Wikipedia (no ACCEPT_CH frame) loaded. The same browser loaded Google in about 330
 * ms with this feature off, or with no proxy credentials.
 *
 * With it off, Chromium learns which hints a site wants from its Accept-CH response header, as it
 * did before the frame existed, and sends them from the next request on. Playwright itself launched
 * with it off from 2021 (microsoft/playwright#10380, for the same restart under interception) until
 * 1.58 (#38472); #40194 is this hang reported against later versions.
 *
 * Playwright's own list is repeated because Chromium keeps only the last `--disable-features` on a
 * command line (base/command_line.cc), and this one comes after Playwright's. Both lists are checked
 * against the launched browser's own command line in `person-browser.test.ts`.
 */
const BEHIND_THE_FILTER_FEATURES = `--disable-features=${[
  ...PLAYWRIGHT_DISABLED_FEATURES,
  "AcceptCHFrame",
].join(",")}`;

/** Where the profile lives: `local` is Chrome on the person's own desktop, which keeps its own keychain. */
export const launchArgsFor = (
  local: boolean,
  sandbox: boolean,
  locale: string,
): string[] => [
  ...(sandbox ? [] : ["--no-sandbox"]),
  // The browser's own language: its tabs, its address bar and the pages' Accept-Language. Turno's
  // language unless the deployment set COMPUTER_LOCALE (locale.ts).
  ...localeLaunchArgs(locale),
  "--disable-dev-shm-usage",
  ...(local ? [] : ["--password-store=basic"]),
  // Drop the automation signals Chromium sets for itself, so a real person who takes the wheel can
  // sign in to a site that refuses obvious automation (Google among them). This is the flag, not a
  // JS patch of `navigator.webdriver`: the flag turns the property off at the source, where spoofing
  // it from a script leaves the other tells a detector cross-checks. It does not change what the Bot
  // may do; the governed path is unchanged. Full Chromium is selected explicitly in both modes;
  // headed mode also provides a window a person can use on the native desktop or virtual display.
  "--disable-blink-features=AutomationControlled",
  BEHIND_THE_FILTER_FEATURES,
];
