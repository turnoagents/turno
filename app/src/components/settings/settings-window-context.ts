import * as React from "react";

/**
 * Whether a settings screen is drawn inside the desktop window (#595).
 *
 * The window supplies its own padding, a 768 column and the scroll area, so the page shells inside
 * it drop the gutters and top padding they use when Settings is a full page. On a phone, and in
 * Admin, the value is false and every screen is drawn exactly as before.
 */
export const SettingsWindowContext = React.createContext(false);

export function useSettingsWindow(): boolean {
  return React.useContext(SettingsWindowContext);
}
