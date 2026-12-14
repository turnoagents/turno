import { useEffect, useRef, useState } from "react";
import { ENT_SCENES, EntMarca } from "./entrada/Entrada";
import { useReducedMotion } from "./showcase-motion";

/** How long one scene holds before the next. */
export const SHOWCASE_MS = 6000;
/** How long the scene takes to fade out before the next one comes in. */
export const SHOWCASE_LEAVE_MS = 240;

/**
 * The right half of the preparation screen: what Turno does while it installs (#304, #309).
 *
 * A PICTURE, NOT A CONTROL. The drawing is inert and the caption says the same thing in words; the
 * dots only say which scene is showing. Three scenes (delegating, approving, connected apps), one
 * every `SHOWCASE_MS`: the scene fades out in `SHOWCASE_LEAVE_MS` and the next comes in. It stops
 * while the pointer is over it, the window is hidden or it is off screen, and holds the first scene
 * when the person asked for less motion. Nothing here is focusable.
 */
export function SetupShowcase({ at: first = 0 }: { at?: number }) {
  const reduced = useReducedMotion();
  const [at, setAt] = useState(first);
  const [leaving, setLeaving] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [hover, setHover] = useState(false);
  const [onScreen, setOnScreen] = useState(true);
  const frame = useRef<HTMLElement>(null);
  useEffect(() => {
    const update = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", update);
    update();
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  useEffect(() => {
    const element = frame.current;
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([entry]) =>
            setOnScreen(entry?.isIntersecting ?? false),
          );
    if (element) observer?.observe(element);
    return () => observer?.disconnect();
  }, []);
  const playing = !reduced && !hidden && !hover && onScreen;
  useEffect(() => {
    if (!playing) {
      setLeaving(false);
      return;
    }
    let swap: ReturnType<typeof setTimeout> | undefined;
    const timer = setInterval(() => {
      setLeaving(true);
      swap = setTimeout(() => {
        setAt((value) => (value + 1) % ENT_SCENES.length);
        setLeaving(false);
      }, SHOWCASE_LEAVE_MS);
    }, SHOWCASE_MS - SHOWCASE_LEAVE_MS);
    return () => {
      clearInterval(timer);
      if (swap) clearTimeout(swap);
    };
  }, [playing]);
  const scene = ENT_SCENES[at % ENT_SCENES.length] ?? ENT_SCENES[0];
  if (!scene) return null;
  return (
    <EntMarca
      dots={{ count: ENT_SCENES.length, at: at % ENT_SCENES.length }}
      hoverProps={{
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
      }}
      leaving={leaving}
      playing={playing}
      reference={frame}
      sceneId={scene.id}
      stage={scene.stage}
      text={scene.text}
      title={scene.title}
    />
  );
}
