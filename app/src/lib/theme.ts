export const THEME_STORAGE_KEY = "openbot-theme";

/**
 * What a person chose: light, dark, or "follow the system". Nothing stored is "system", which is
 * what an app on a Mac does by default (BETA-UX-2 #12); a stored "light" or "dark" is a choice
 * somebody made, or the one an earlier version wrote on the first run, and is kept.
 */
export type ThemePreference = "light" | "dark" | "system";

export const THEME_PREFERENCES: ThemePreference[] = ["system", "light", "dark"];

/** The words for each choice; the screen translates them where it draws them. */
export const THEME_LABELS: Record<ThemePreference, string> = {
  system: "Same as the system",
  light: "Light",
  dark: "Dark",
};

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "light" || value === "dark" || value === "system";
}

export function parseThemePreference(value: string | null): ThemePreference {
  return value === "dark" || value === "light" ? value : "system";
}

/** Whether the page is drawn dark for this choice, given what the system asks for right now. */
export function resolveDark(
  preference: ThemePreference,
  systemDark: boolean,
): boolean {
  return preference === "system" ? systemDark : preference === "dark";
}

export function parseStoredDarkTheme(value: string | null) {
  return value === "dark";
}

type ThemeEffects = {
  setStoredValue: (key: string, value: string) => void;
  toggleRootClass: (name: string, force: boolean) => void;
  setRootColorScheme: (scheme: "dark" | "light") => void;
};

/** Stores the choice and paints the resolved theme. The desktop shell follows the `dark` class. */
export function applyTheme(
  preference: ThemePreference,
  systemDark: boolean,
  effects: ThemeEffects,
) {
  const dark = resolveDark(preference, systemDark);
  effects.setStoredValue(THEME_STORAGE_KEY, preference);
  effects.toggleRootClass("dark", dark);
  // `index.html` sets this inline before paint, and an inline style outranks the palette.
  effects.setRootColorScheme(dark ? "dark" : "light");
}

export function applyDarkTheme(dark: boolean, effects: ThemeEffects) {
  applyTheme(dark ? "dark" : "light", dark, effects);
}
