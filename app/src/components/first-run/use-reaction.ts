import { useEffect, useState } from "react";
import { type ActiveReaction, REACTION_MS } from "./mascot";

/**
 * The reaction that is playing now: the one asked for, until its time is up, and then nothing.
 * `think` and `sleepy` have no end of their own: they hold until a new request replaces them. Asking
 * for the same kind again (a new id) plays it again.
 */
export function useTimedReaction(
  reaction: ActiveReaction | null | undefined,
): ActiveReaction | null {
  const [active, setActive] = useState<ActiveReaction | null>(null);
  useEffect(() => {
    setActive(reaction ?? null);
    const ms = reaction ? REACTION_MS[reaction.kind] : null;
    if (!reaction || ms === null) return;
    const done = setTimeout(() => setActive(null), ms + 400);
    return () => clearTimeout(done);
  }, [reaction]);
  return active;
}
