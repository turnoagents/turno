import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import { previewBoundary } from "./tauri-boundary";

/**
 * NO PORTUGUESE LEFT ON SCREEN WHEN THE WINDOW IS IN ENGLISH (#445, Atlas's review, point 3).
 *
 * The r2 delivery's `-en` captures still carried "Neste computador", "Atualizar", "Abrir pasta de
 * logs" and "2,5 GB": the code wrote them in Portuguese while the rest of the window was in English,
 * and the translation pass has nothing to do with a sentence that is already Portuguese. A screenshot
 * caught it; this test catches it before the screenshots are taken.
 *
 * Read literally: any text node in the rendered window that carries a letter only Portuguese uses, or
 * a word from the small list of UI words this window draws, fails. English is the source, so an
 * English window must contain the source and nothing translated.
 */
const PORTUGUESE_WORDS =
  /[ãõçáéíóúâêôà]|\b(não|você|neste|nesta|abrir|copiar|atualizar|reiniciar|parar|diagnóstico|pasta|registros|serviço|execução|memória|versão|instalado|pronto|parado|iniciando|aplicativo|bancos? de dados|agente|agentes|conversas|aprendizado|motor|contêineres|saudável|verificando|preparando|baixando|salvando|iniciando os serviços)\b/i;

const calls: Array<{ command: string }> = [];

type Emit = (payload: { step: string }) => void;
const listeners: Emit[] = [];

/**
 * THE NATIVE BOUNDARY, ANSWERED HERE (#445, r6).
 *
 * It used to `mock.module("@tauri-apps/api/core")`, and that poisoned the whole run: `bun test src`
 * walks every file in ONE process, and a module mock replaces the module for the files that come
 * after it too. The replacement was missing `transformCallback`, so every later test that imported
 * the Tauri client died with `Export named 'transformCallback' not found`, and the suite lost ~127
 * tests while every file passed on its own. `previewBoundary` is the seam the product itself uses,
 * answers the same two calls, and touches no module.
 */
const boundary = previewBoundary({
  invoke: async (command: string) => {
    calls.push({ command });
    if (command === "desktop_status")
      return {
        openbotRunning: true,
        openbotHeld: false,
        processes: [{ name: "server", memoryBytes: 214_000_000 }],
        containers: [
          { name: "openbot-desktop-server-1", memoryBytes: 402_000_000 },
        ],
        // The row that reads "On this computer" is only drawn when there is a back end (#445).
        intelligenceStack: "local-abc",
        intelligenceContainers: [],
        engine: "docker",
        engineMemoryMib: 6144,
        root: "/Users/someone/Turno",
        appPort: 3010,
        version: "1.1.0",
        build: "Built 2026-11-22 09:00 UTC, from 4cd7279",
        logFolder: "/Users/someone/Library/Logs/Turno",
      };
    return null;
  },
});
const { StatusWindow } = await import("./StatusWindow");
const { PostgresSetup } = await import("./PostgresSetup");

/*
 * Instalada dentro do teste e desinstalada no fim, como em `language-keeps-setup`: a fronteira é uma
 * troca de processo inteiro, e deixá-la trocada faz os ficheiros seguintes falarem com o preview em
 * vez do Tauri (#445, r6).
 */
let restoreBoundary: () => void = () => {};
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost:3020/?lang=en" });
  restoreBoundary = boundary.install();
});
afterEach(() => {
  cleanup();
  calls.length = 0;
  listeners.length = 0;
});
afterAll(async () => {
  restoreBoundary();
  await GlobalRegistrator.unregister();
});

/** Every string the window actually shows: text nodes, plus the spoken attributes. */
function shownText(container: HTMLElement): string[] {
  const found: string[] = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.nodeValue ?? "").trim();
    if (text) found.push(text);
  }
  for (const element of Array.from(
    container.querySelectorAll("[aria-label],[title],[placeholder],[alt]"),
  ))
    for (const name of ["aria-label", "title", "placeholder", "alt"]) {
      const value = element.getAttribute(name);
      if (value) found.push(value);
    }
  return found;
}

test("the Status window shows no Portuguese when the window is in English", async () => {
  const view = render(<StatusWindow readEveryMs={60_000} />);
  await waitFor(() =>
    expect(view.container.querySelector(".status-part")).not.toBeNull(),
  );
  const offences = shownText(view.container).filter((text) =>
    PORTUGUESE_WORDS.test(text),
  );
  expect(offences).toEqual([]);
});

test("the preparation screen shows no Portuguese when the window is in English", async () => {
  const view = render(<PostgresSetup autoStart={false} locale="en" />);
  await waitFor(() =>
    expect(view.container.querySelector(".turno-setup")).not.toBeNull(),
  );
  const offences = shownText(view.container).filter((text) =>
    PORTUGUESE_WORDS.test(text),
  );
  expect(offences).toEqual([]);
});
