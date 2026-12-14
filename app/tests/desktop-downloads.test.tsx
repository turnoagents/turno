// Ported from CopilotKit/OpenBot, #2825 (MIT).
// Copyright (c) 2026 CopilotKit. See LICENSE-MIT-COPILOTKIT and THIRD_PARTY_NOTICES.md.

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { Toaster } from "@/components/ui/toast";
import i18n from "@/i18n";
import { useDesktopDownloads } from "@/lib/desktop/downloads";
import { settleReactWork } from "./settle-react-work";

/**
 * A download in Turno Desktop, as its window reports it (`desktop/src-tauri/src/downloads.rs`): the
 * page says where the file went and offers Show in Finder, or says it wasn't saved. Seen on
 * 2026-12-02 in OpenBot Desktop 1.2.8: the file was in Downloads and nothing said so.
 */

beforeAll(async () => {
  // The assertions are written in English; the product's default locale is pt-BR.
  await i18n.changeLanguage("en");
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010" });
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
});
afterAll(async () => {
  await settleReactWork();
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

type Call = { command: string; args?: unknown };
let calls: Call[] = [];

/** The Desktop window, as the page sees it: `show_download` answers as the shell does. */
function installDesktop(show: "shown" | "refused" = "shown") {
  calls = [];
  let callbacks = 0;
  (
    window as unknown as {
      __TAURI_INTERNALS__: {
        transformCallback: () => number;
        unregisterCallback: () => void;
        invoke: (command: string, args?: unknown) => Promise<unknown>;
      };
    }
  ).__TAURI_INTERNALS__ = {
    transformCallback: () => {
      callbacks += 1;
      return callbacks;
    },
    unregisterCallback: () => {},
    invoke: async (command, args) => {
      calls.push({ command, args });
      if (command === "plugin:openbot-desktop|show_download") {
        if (show === "refused") {
          throw "Turno couldn't open the folder. Try again.";
        }
        return null;
      }
      throw new Error(`the page may not ask ${command}`);
    },
  };
}

function Page() {
  useDesktopDownloads();
  return <Toaster />;
}

/** What Turno Desktop dispatches once a download ends (`downloads::tell_script`). */
function desktopSaid(detail: unknown) {
  window.dispatchEvent(
    new CustomEvent("openbot:download", { detail, cancelable: true }),
  );
}

test("a saved download says where the file went, and Show in Finder asks the desktop for it", async () => {
  installDesktop();
  const view = render(<Page />);
  desktopSaid({
    id: 7,
    fileName: "Q3 launch plan.pdf",
    folder: "Downloads",
    saved: true,
    system: "macos",
  });

  expect(await view.findByText("Downloaded Q3 launch plan.pdf")).toBeTruthy();
  expect(view.getByText("It's in your Downloads folder.")).toBeTruthy();

  fireEvent.click(view.getByRole("button", { name: "Show in Finder" }));
  await waitFor(() =>
    expect(calls).toEqual([
      {
        command: "plugin:openbot-desktop|show_download",
        args: { id: 7 },
      },
    ]),
  );
});

test("a download the window could not save is said, never dropped", async () => {
  installDesktop();
  const view = render(<Page />);
  desktopSaid({
    id: 8,
    fileName: "Q3 launch plan.pdf",
    folder: "Downloads",
    saved: false,
    system: "macos",
  });

  expect(
    await view.findByText("Couldn't download Q3 launch plan.pdf"),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Show in Finder" })).toBeNull();
});

test("a refusal to show the file is said, with the desktop's own sentence", async () => {
  installDesktop("refused");
  const view = render(<Page />);
  desktopSaid({
    id: 9,
    fileName: "plan.pdf",
    folder: "Downloads",
    saved: true,
    system: "macos",
  });

  fireEvent.click(await view.findByRole("button", { name: "Show in Finder" }));
  expect(
    await view.findByText("Turno couldn't open the folder. Try again."),
  ).toBeTruthy();
});

test("something that is not a download is left alone", async () => {
  installDesktop();
  const view = render(<Page />);
  desktopSaid({ id: "seven", fileName: "plan.pdf" });
  await settleReactWork();
  expect(view.queryByText(/Downloaded|Couldn't download/)).toBeNull();
  expect(calls).toEqual([]);
});

test("the notice speaks the person's language", async () => {
  await i18n.changeLanguage("pt-BR");
  installDesktop();
  const view = render(<Page />);
  desktopSaid({
    id: 10,
    fileName: "plano Q3.pdf",
    folder: "Downloads",
    saved: true,
    system: "macos",
  });

  expect(
    await view.findByText("Download concluído: plano Q3.pdf"),
  ).toBeTruthy();
  expect(view.getByText("Está na pasta Downloads.")).toBeTruthy();
  expect(view.getByRole("button", { name: "Mostrar no Finder" })).toBeTruthy();
  await i18n.changeLanguage("en");
});
