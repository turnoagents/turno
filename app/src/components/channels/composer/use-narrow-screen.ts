import { useEffect, useState } from "react";

const QUERY = "(max-width: 639px)";

/** Below Tailwind's `sm`: the message bar folds its secondary controls and shortens its placeholder. */
export function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia?.(QUERY).matches === true,
  );
  useEffect(() => {
    const media = window.matchMedia?.(QUERY);
    if (!media) return;
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return narrow;
}
