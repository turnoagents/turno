import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import {
  applyTheme,
  parseThemePreference,
  resolveDark,
  THEME_STORAGE_KEY,
  type ThemePreference,
} from "@/lib/theme";

type ThemeContextValue = {
  /** Whether the page is dark right now, whatever the choice. */
  dark: boolean;
  /** What the person chose: light, dark, or follow the system. */
  preference: ThemePreference;
  setPreference: (preference: ThemePreference) => void;
  setDark: (dark: boolean) => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

const SYSTEM_DARK = "(prefers-color-scheme: dark)";

function systemPrefersDark() {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia(SYSTEM_DARK).matches
  );
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreference] = useState(() =>
    parseThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY)),
  );
  const [systemDark, setSystemDark] = useState(systemPrefersDark);

  // Follows the system while it is the choice: the Mac changes at sunset and the page changes with it.
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(SYSTEM_DARK);
    const follow = () => setSystemDark(query.matches);
    follow();
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  }, []);

  useEffect(() => {
    applyTheme(preference, systemDark, {
      setStoredValue: (key, value) => window.localStorage.setItem(key, value),
      toggleRootClass: (name, force) =>
        document.documentElement.classList.toggle(name, force),
      setRootColorScheme: (scheme) => {
        document.documentElement.style.colorScheme = scheme;
      },
    });
  }, [preference, systemDark]);

  return (
    <ThemeContext.Provider
      value={{
        dark: resolveDark(preference, systemDark),
        preference,
        setPreference,
        setDark: (dark) => setPreference(dark ? "dark" : "light"),
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

/**
 * The theme where a provider is above, `null` where none is (a frame drawn on its own, as the tests
 * of the skins do): a button that only switches the theme can then be left out instead of throwing.
 */
export function useOptionalTheme() {
  return useContext(ThemeContext) ?? null;
}

export function useTheme() {
  const value = useContext(ThemeContext);

  if (!value) {
    throw new Error("useTheme must be used within ThemeProvider");
  }

  return value;
}
