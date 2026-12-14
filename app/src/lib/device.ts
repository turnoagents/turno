import { type DeviceAnswer, deviceOf } from "@openbot/shared/device";

/**
 * Which phone this is, read once at startup and left on the document.
 *
 * `main.tsx` calls `markDevice()`, which writes `data-device` and `data-install` on `<html>` before
 * React renders. Both the CSS and the screens read those attributes, so there is exactly one answer
 * per page load and no component can disagree with the stylesheet about what it is running on.
 *
 * CSS is the reason this is an attribute rather than React state: the system font, the tap highlight
 * and the notch's padding have to be right on the first paint, before a component could mount.
 */
export const DEVICE_ATTRIBUTE = "data-device";
export const INSTALL_ATTRIBUTE = "data-install";

/** The page as it stands now, from the attributes `markDevice` wrote. */
export function deviceHere(): DeviceAnswer {
  if (typeof document === "undefined") {
    return { family: "other", install: "browser", phone: false };
  }
  const root = document.documentElement;
  const family = root.getAttribute(DEVICE_ATTRIBUTE);
  const install = root.getAttribute(INSTALL_ATTRIBUTE);
  return {
    family: family === "ios" || family === "android" ? family : "other",
    install: install === "installed" ? "installed" : "browser",
    phone: family === "ios" || family === "android",
  };
}

/**
 * Writes the answer on `<html>` for the stylesheet and for `deviceHere`. Call before the first
 * render; a second call is harmless and simply rewrites the same two attributes.
 */
export function markDevice(
  root: HTMLElement = document.documentElement,
): DeviceAnswer {
  const answer = deviceOf({
    navigator: typeof navigator === "undefined" ? null : navigator,
    matchMedia:
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? (query) => window.matchMedia(query)
        : null,
  });
  root.setAttribute(DEVICE_ATTRIBUTE, answer.family);
  root.setAttribute(INSTALL_ATTRIBUTE, answer.install);
  return answer;
}
