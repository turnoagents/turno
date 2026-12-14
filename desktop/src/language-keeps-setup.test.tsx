import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { previewBoundary } from "./tauri-boundary";

/**
 * TROCAR DE IDIOMA NÃO PODE MEXER NA INSTALAÇÃO (#445, revisão do Atlas, ponto 1).
 *
 * The window is mounted the way `main.tsx` mounts it — the whole `Desktop`, not the setup screen on
 * its own — because the defect lived in the wrapper: a `key={locale}` there remounted everything below
 * it. Mounting `PostgresSetup` directly hid that entirely, which is how the r2 delivery passed its own
 * tests and still wiped a running install.
 *
 * Mid-install, a language change used to lose `busy`, `phase` and the failure; "Start Turno" came
 * back and pressing it started a second `install_postgres`. Here the language is changed with the
 * install in flight and with a failure on screen, and the screen must be exactly as it was.
 */

const calls: Array<{ command: string; args?: unknown }> = [];
let installPending = false;
let failInstall = false;
let failAtPhase = "";

/** The native boundary, answered as the install's two calls (#445). */
const boundary = previewBoundary({
  invoke: async (command: string) => {
    calls.push({ command });
    /*
     * This window has the account gate in front of the app now (#449): the test is about the language,
     * and a window with an account goes straight through. The gate's own behaviour is
     * `entrada/account-gate.test.tsx`.
     */
    if (command === "plugin:openbot-desktop|account")
      return { linked: true, identity: { id: "t", email: "t@example.test" } };
    if (command === "default_root") return "/tmp/turno-test";
    if (command === "postgres_only") return true;
    if (command === "install_postgres") {
      boundary.emit("setup:mode", { mode: "installing" });
      if (installPending) await new Promise<void>(() => {});
      if (failInstall) {
        failInstall = false;
        if (failAtPhase) boundary.emit("setup:progress", { step: failAtPhase });
        await new Promise((resolve) => setTimeout(resolve, 5));
        throw { said: "The local software could not be installed." };
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
      return null;
    }
    return null;
  },
});
/*
 * Instalada DENTRO do teste e desinstalada no fim: `useBoundary` troca a fronteira de todo o processo,
 * e deixá-la trocada fazia os ficheiros seguintes falarem com a fronteira do preview em vez do Tauri
 * — 114 falhas num `bun test src` que passava ficheiro a ficheiro (#445, r6).
 */
let restoreBoundary: () => void = () => {};
const emitPhase = (step: string) => boundary.emit("setup:progress", { step });

const { Desktop } = await import("./Desktop");

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost:3020/" });
  restoreBoundary = boundary.install();
  /*
   * The Tauri client reads this global as soon as it is imported. It is here, and empty, only so the
   * import does not throw: every call the window makes goes through `tauri-boundary`, which the test
   * answers itself.
   */
  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ =
    {
      invoke: async () => null,
      transformCallback: () => 0,
    };
});
afterEach(() => {
  cleanup();
  calls.length = 0;
  installPending = false;
  failInstall = false;
  window.localStorage.clear();
});
afterAll(async () => {
  restoreBoundary();
  await GlobalRegistrator.unregister();
});

/** O botão de começar, pelo texto de origem: o nome acessível muda com a tradução. */
const startButton = (view: { container: HTMLElement }) =>
  [...view.container.querySelectorAll("button")].find((button) =>
    /^(Start|Iniciar) o? ?Turno$/.test((button.textContent ?? "").trim()),
  ) ?? null;

const changeLanguage = (locale: "pt-BR" | "en") => {
  act(() => {
    window.dispatchEvent(new CustomEvent("turno:locale", { detail: locale }));
  });
};

test("changing the language mid-install keeps the phase, the single call, and hides Start", async () => {
  installPending = true;
  const view = render(<Desktop />);
  // The window lands on the setup screen once `postgres_only` answers.
  await waitFor(() => expect(startButton(view)).not.toBeNull());
  await userEvent.click(startButton(view) as HTMLButtonElement);
  await waitFor(() =>
    expect(calls.some((c) => c.command === "install_postgres")).toBe(true),
  );
  emitPhase("services");
  await waitFor(() =>
    expect(
      view.container.querySelector(
        '.v2-setup-card [aria-current="step"] .v2-setup-row-label',
      )?.textContent,
    ).toBeTruthy(),
  );

  changeLanguage("en");
  changeLanguage("pt-BR");

  expect(calls.filter((c) => c.command === "install_postgres")).toHaveLength(1);
  expect(startButton(view)).toBeNull();
  // The step it is on is still on screen, in the language the window is in now.
  expect(
    view.container.querySelector(
      '.v2-setup-card [aria-current="step"] .v2-setup-row-label',
    )?.textContent,
  ).toBe("Ligando os serviços");
});

test("changing the language with a failure on screen keeps the failure", async () => {
  failInstall = true;
  failAtPhase = "env";
  const view = render(<Desktop />);
  await waitFor(() => expect(startButton(view)).not.toBeNull());
  await userEvent.click(startButton(view) as HTMLButtonElement);
  await waitFor(
    () => expect(view.getByText(/could not be installed/)).toBeTruthy(),
    { timeout: 3000 },
  );
  const before = view.getByRole("alert").textContent;

  changeLanguage("en");
  changeLanguage("pt-BR");

  expect(view.getByRole("alert").textContent).toBe(before);
  expect(calls.filter((c) => c.command === "install_postgres")).toHaveLength(1);
});

/**
 * O PROGRESSO CONTINUA A ANDAR COM O IDIOMA TROCADO (#445, revisão r3, ponto grave).
 *
 * The r3 translation kept the first source of every node and wrote it back, so a number React updated
 * went back to what it first said: the percentage froze at 12%. This is the same defect at the
 * window's own level, with the value changing between language changes.
 */
test("the percentage keeps moving while the language is changed", async () => {
  installPending = true;
  const view = render(<Desktop />);
  await waitFor(() => expect(startButton(view)).not.toBeNull());
  await userEvent.click(startButton(view) as HTMLButtonElement);
  await waitFor(() =>
    expect(calls.some((c) => c.command === "install_postgres")).toBe(true),
  );

  // The percentage is the bar's own `aria-valuenow`: the number is drawn as width, not as text.
  /*
   * The bar's `aria-valuenow` is an attribute the observer does not touch, so it would stay right
   * even with the r3 defect. What froze was the sentence beside the steps, which the install rewrites
   * as it moves: that text is what this checks.
   */
  const activeLabel = () =>
    view.container
      .querySelector('.v2-setup-card [aria-current="step"] .v2-setup-row-label')
      ?.textContent?.trim() ?? "";
  boundary.emit("setup:progress", { step: "deployment" });
  // The window opens in Portuguese (CEO, #121), so the active row is translated.
  await waitFor(() => expect(activeLabel()).toContain("Baixando o Turno"));

  changeLanguage("en");
  // The install moves to the next step while the window is in English.
  boundary.emit("setup:progress", { step: "images" });
  await waitFor(() =>
    expect(activeLabel()).toContain("Downloading agent components"),
  );
  changeLanguage("pt-BR");
  await waitFor(() =>
    expect(activeLabel()).toContain("Baixando as peças dos agentes"),
  );
});
