import { useEffect, useState } from "react";

/** Whether the window is at least `breakpoint` wide; the source panel uses 1024. */
export function useWide(breakpoint = 1024) {
  const [wide, setWide] = useState<boolean>(() =>
    typeof window === "undefined"
      ? true
      : window.matchMedia(`(min-width:${breakpoint}px)`).matches,
  );

  useEffect(() => {
    const query = window.matchMedia(`(min-width:${breakpoint}px)`);
    const onChange = () => setWide(query.matches);
    query.addEventListener("change", onChange);
    setWide(query.matches);
    return () => query.removeEventListener("change", onChange);
  }, [breakpoint]);

  return wide;
}
