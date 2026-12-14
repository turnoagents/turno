import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { installTranslation } from "./i18n";
import { previewBoundary } from "./tauri-boundary";

const { isReconnectingPage, ReconnectingView, ReconnectingWindow } =
  await import("./ReconnectingWindow");

let restoreBoundary: () => void = () => {};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost:3020/#reconnecting" });
});

afterEach(() => {
  cleanup();
  restoreBoundary();
  restoreBoundary = () => {};
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

describe("isReconnectingPage", () => {
  test("matches only the #reconnecting hash", () => {
    expect(isReconnectingPage("#reconnecting")).toBe(true);
    expect(isReconnectingPage("")).toBe(false);
    expect(isReconnectingPage("#status")).toBe(false);
    expect(isReconnectingPage("#shutting-down")).toBe(false);
  });
});

describe("ReconnectingWindow behavior", () => {
  test("starts in 3a reconnecting phase, switches to 3b failed on event, ignores stale seq, and invokes retry_app_page", async () => {
    const invoked: string[] = [];
    const mock = previewBoundary({
      invoke: async (command) => {
        invoked.push(command);
        if (command === "reconnecting_status") {
          return { seq: 1, phase: "reconnecting", retryInSecs: 8 };
        }
        return null;
      },
    });
    restoreBoundary = mock.install();

    const view = render(<ReconnectingWindow />);
    await waitFor(() => expect(invoked).toContain("reconnecting_status"));
    expect(view.getByText("Reconnecting to Turno…")).toBeTruthy();
    expect(
      view.getByText("The server is slow to respond. Trying again in 8 s."),
    ).toBeTruthy();
    expect(view.getByRole("button", { name: "Try now" })).toBeTruthy();
    expect(view.getByRole("button", { name: "View details" })).toBeTruthy();

    // Backend crosses 30 s -> emits 3b failed.
    act(() => {
      mock.emit("app-page:status", {
        seq: 2,
        phase: "failed",
        lastAttemptSecs: 4,
        detail: "ServerError(502)",
      });
    });
    expect(view.getByText("Couldn't open Turno")).toBeTruthy();
    expect(
      view.getByText(
        "The computer running Turno didn't respond. Check that it's on and connected to the internet.",
      ),
    ).toBeTruthy();
    expect(
      view.getByText("Retrying every 30 s · last try 4 s ago"),
    ).toBeTruthy();
    const retryButton = view.getByRole("button", { name: "Try again" });
    expect(retryButton).toBeTruthy();

    // View details toggles diagnostic detail.
    fireEvent.click(view.getByRole("button", { name: "View details" }));
    expect(view.getByText("ServerError(502)")).toBeTruthy();

    // Out-of-order stale event (seq 1) must not revert failed back to reconnecting.
    act(() => {
      mock.emit("app-page:status", { seq: 1, phase: "reconnecting" });
    });
    expect(view.getByText("Couldn't open Turno")).toBeTruthy();

    // Clicking Try again invokes `retry_app_page`.
    fireEvent.click(retryButton);
    await waitFor(() => expect(invoked).toContain("retry_app_page"));

    // Backend acknowledges manual retry with seq 3 -> returns to 3a reconnecting.
    act(() => {
      mock.emit("app-page:status", {
        seq: 3,
        phase: "reconnecting",
        retryInSecs: 1,
      });
    });
    expect(view.getByText("Reconnecting to Turno…")).toBeTruthy();
    expect(view.getByRole("button", { name: "Try now" })).toBeTruthy();
  });

  test("catches up to failed phase from reconnecting_status on mount", async () => {
    const mock = previewBoundary({
      invoke: async (command) => {
        if (command === "reconnecting_status") {
          return { seq: 4, phase: "failed", lastAttemptSecs: 4 };
        }
        return null;
      },
    });
    restoreBoundary = mock.install();

    const view = render(<ReconnectingWindow />);
    await waitFor(() =>
      expect(view.getByText("Couldn't open Turno")).toBeTruthy(),
    );
    expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  test("translates 3a and 3b phases into pt-BR via installTranslation", async () => {
    const view = render(
      <ReconnectingView
        phase="reconnecting"
        retryInSecs={8}
        onRetry={() => {}}
      />,
    );
    const uninstall = installTranslation(view.container);
    try {
      expect(view.container.textContent).toContain("Reconectando ao Turno…");
      expect(view.container.textContent).toContain(
        "O servidor está demorando para responder. Tentando de novo em 8 s.",
      );
      expect(view.container.textContent).toContain("Tentar agora");
      expect(view.container.textContent).toContain("Ver detalhes");

      view.rerender(
        <ReconnectingView
          phase="failed"
          lastAttemptSecs={4}
          onRetry={() => {}}
        />,
      );
      await waitFor(() => {
        expect(view.container.textContent).toContain(
          "Não deu para abrir o Turno",
        );
        expect(view.container.textContent).toContain(
          "O computador que roda o Turno não respondeu. Confira se ele está ligado e conectado à internet.",
        );
        expect(view.container.textContent).toContain("Tentar de novo");
        expect(view.container.textContent).toContain(
          "Tentando sozinho a cada 30 s · última tentativa há 4 s",
        );
      });
    } finally {
      uninstall();
    }
  });
});
