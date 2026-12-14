// Ported from CopilotKit/OpenBot, #2825 (MIT).
// Copyright (c) 2026 CopilotKit. See LICENSE-MIT-COPILOTKIT and THIRD_PARTY_NOTICES.md.

import { useEffect } from "react";
import { toast } from "@/components/ui/toast";
import i18n from "@/i18n";
import { invokeDesktop } from "./queries";

/**
 * A FILE DOWNLOADED INSIDE TURNO DESKTOP, AND WHERE IT WENT.
 *
 * In a browser a download shows in the browser's own downloads. The Desktop window is a web view
 * with no downloads of its own: a file the page handed over (an artifact's Download, a sent file, a
 * picture, a table) was saved in Downloads and nobody was told. Seen on 2026-12-02 in OpenBot
 * Desktop 1.2.8: "click download, spinner spins, nothing happens… oh wait, they DID download to my
 * downloads folder… but it was silent".
 *
 * Once a download ends, Turno Desktop dispatches `openbot:download` on the window
 * (desktop/src-tauri/src/downloads.rs). The page says where the file went, with Show in Finder (or
 * File Explorer), or that it wasn't saved. The event names the file and its folder, never a path;
 * Show asks the desktop for the file it saved by the number the event gave (`show_download`).
 */
export const DESKTOP_DOWNLOAD = "openbot:download";

/** `openbot:download`'s detail, as Turno Desktop sends it (`downloads::Told`). */
export type DesktopDownload = {
  id: number;
  fileName: string;
  /** The folder's name: Downloads. */
  folder: string;
  saved: boolean;
  system: "macos" | "windows" | "linux";
};

/** What the button that shows the file is called on each system. */
export function showLabel(system: DesktopDownload["system"]): string {
  if (system === "macos") return i18n.t("Show in Finder");
  if (system === "windows") return i18n.t("Show in File Explorer");
  return i18n.t("Show in folder");
}

/**
 * The system this window runs on, for the words of a desktop-only action.
 *
 * The desktop sends the system with each download; a screen that offers the action before a
 * download exists reads it from the browser the same way the shell would.
 */
export function desktopSystem(): DesktopDownload["system"] {
  if (typeof navigator === "undefined") return "macos";
  if (/Windows/i.test(navigator.userAgent)) return "windows";
  if (
    /Linux/i.test(navigator.userAgent) &&
    !/Android/i.test(navigator.userAgent)
  )
    return "linux";
  return "macos";
}

export function isDesktopDownload(detail: unknown): detail is DesktopDownload {
  const told = detail as Partial<DesktopDownload> | null;
  return (
    typeof told?.id === "number" &&
    typeof told.fileName === "string" &&
    typeof told.folder === "string" &&
    typeof told.saved === "boolean"
  );
}

/** What the desktop said when it refused to show the file. */
function refusalSaid(refusal: unknown): string {
  if (refusal instanceof Error) return refusal.message;
  return typeof refusal === "string" ? refusal : "";
}

/** Ask the desktop to show the file; a refusal is said, never dropped. */
export async function revealDownload(download: DesktopDownload) {
  try {
    await invokeDesktop("show_download", { id: download.id });
  } catch (refusal) {
    toast.add({
      title: i18n.t("Couldn't show {{name}}", { name: download.fileName }),
      description: refusalSaid(refusal) || i18n.t("Try again in a moment."),
      type: "error",
    });
  }
}

/** Say what became of one download. */
export function tellDownload(download: DesktopDownload) {
  if (!download.saved) {
    toast.add({
      title: i18n.t("Couldn't download {{name}}", {
        name: download.fileName,
      }),
      description: i18n.t("Try again in a moment."),
      type: "error",
    });
    return;
  }
  toast.add({
    title: i18n.t("Downloaded {{name}}", { name: download.fileName }),
    description: download.folder
      ? i18n.t("It's in your {{folder}} folder.", {
          folder: download.folder,
        })
      : undefined,
    type: "success",
    // Long enough to reach for the button.
    timeout: 10_000,
    actionProps: {
      children: showLabel(download.system),
      onClick: () => void revealDownload(download),
    },
  });
}

/**
 * Listens for Turno Desktop's word on each download, for as long as the app is open. Cancelling the
 * event tells the desktop the page said it.
 */
export function useDesktopDownloads() {
  useEffect(() => {
    const heard = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (!isDesktopDownload(detail)) return;
      event.preventDefault();
      tellDownload(detail);
    };
    window.addEventListener(DESKTOP_DOWNLOAD, heard);
    return () => window.removeEventListener(DESKTOP_DOWNLOAD, heard);
  }, []);
}
