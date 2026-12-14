/**
 * What this device calls itself, for the computer's approval list.
 *
 * The person approving sees "iPhone · iOS" and decides; they do not need a serial number, and the
 * phone should not send one. So both values are derived from the browser's own user agent, cut to
 * the contract's limits (60 and 40 characters), and contain nothing that identifies a person.
 */

/** The device, in a few words: `iPhone`, `iPad`, `Android`, `Mac`, `Windows`, `Linux`. */
export function deviceName(userAgent = navigator.userAgent): string {
  if (/iPhone/i.test(userAgent)) return "iPhone";
  if (/iPad/i.test(userAgent)) return "iPad";
  if (/Android/i.test(userAgent)) return "Android";
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "Mac";
  if (/Windows/i.test(userAgent)) return "Windows";
  if (/Linux/i.test(userAgent)) return "Linux";
  return "Browser";
}

/** The system, with its major version when the browser tells it: `iOS 18`, `Android 15`. */
export function deviceSystem(userAgent = navigator.userAgent): string {
  const ios = /OS (\d+)[._]\d+/.exec(userAgent);
  if (ios && /iPhone|iPad/.test(userAgent)) return `iOS ${ios[1]}`;
  const android = /Android (\d+)/.exec(userAgent);
  if (android) return `Android ${android[1]}`;
  const mac = /Mac OS X (\d+)[._](\d+)/.exec(userAgent);
  if (mac) return `macOS ${mac[1]}.${mac[2]}`;
  const windows = /Windows NT (\d+\.\d+)/.exec(userAgent);
  if (windows) return `Windows ${windows[1]}`;
  return deviceName(userAgent);
}

/** The contract's limits, in one place so the two ends cannot disagree. */
export const NAME_LIMIT = 60;
export const SYSTEM_LIMIT = 40;

/** A value cut to the limit without splitting a character in half. */
export function within(value: string, limit: number): string {
  return [...value].slice(0, limit).join("");
}
