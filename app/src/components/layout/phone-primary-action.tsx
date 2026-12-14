import { createContext, useContext } from "react";

/**
 * Design System v1.1: the page's primary action on the phone's top bar.
 *
 * The top bar is 52 high and the page bar 52 under it; there is no room for "Nova rotina" in words.
 * A page that has one primary asks the frame for the plus that opens it, and `PageShell` hides its
 * own action in the page bar below 900px while the frame draws the 32px icon button instead.
 *
 * The frame owns the state; a page only calls `setAction` through `PageShell`'s `phoneAction`.
 */
export type PhonePrimaryAction = {
  /** The accessible name of the icon-only button, such as "Nova rotina". */
  label: string;
  onClick: () => void;
};

export type PhonePrimaryActionSlot = {
  action: PhonePrimaryAction | null;
  setAction: (action: PhonePrimaryAction | null) => void;
};

export const PhonePrimaryActionContext =
  createContext<PhonePrimaryActionSlot | null>(null);

export function usePhonePrimaryActionSlot(): PhonePrimaryActionSlot | null {
  return useContext(PhonePrimaryActionContext);
}
