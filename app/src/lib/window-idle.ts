import { useEffect } from "react";

/**
 * Marks `document.documentElement[data-window-idle="true"]` while the tab is hidden or the
 * window has no focus so ambient idle CSS animations (such as resting agent faces) pause without
 * triggering React re-renders, and resume the instant focus returns (#758).
 */
export function watchWindowIdle(
  doc: Document = document,
  win: Window = window,
): () => void {
  const apply = (idle: boolean) => {
    if (idle) {
      doc.documentElement.dataset.windowIdle = "true";
    } else {
      delete doc.documentElement.dataset.windowIdle;
    }
  };

  const sync = () => {
    const unfocused =
      typeof doc.hasFocus === "function" ? !doc.hasFocus() : false;
    apply(doc.hidden || unfocused);
  };

  const onBlur = () => apply(true);
  const onFocus = () => apply(doc.hidden);
  const onVisibility = () => sync();

  sync();
  win.addEventListener("blur", onBlur);
  win.addEventListener("focus", onFocus);
  doc.addEventListener("visibilitychange", onVisibility);

  return () => {
    win.removeEventListener("blur", onBlur);
    win.removeEventListener("focus", onFocus);
    doc.removeEventListener("visibilitychange", onVisibility);
    delete doc.documentElement.dataset.windowIdle;
  };
}

export function useWindowIdleFlag() {
  useEffect(() => watchWindowIdle(), []);
}
