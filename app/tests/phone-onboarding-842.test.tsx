import { afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import {
  buildMobileOnboardingSteps,
  PhoneNoComputerOnboarding,
  TURNO_DOWNLOAD_URL,
} from "@/components/remote/phone-onboarding";
import i18n from "@/i18n";

beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});

afterEach(() => {
  cleanup();
});

function wrap(ui: React.ReactElement) {
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
}

describe("PhoneNoComputerOnboarding (#842)", () => {
  test("includes Home Screen install step outside PWA and skips it in standalone mode", () => {
    expect(buildMobileOnboardingSteps(false)).toEqual([
      "team",
      "privacy",
      "install",
      "activate",
    ]);
    expect(buildMobileOnboardingSteps(true)).toEqual([
      "team",
      "privacy",
      "activate",
    ]);
  });

  test("walks through all 4 steps in pt-BR and exposes share, mailto and re-check actions", async () => {
    await i18n.changeLanguage("pt-BR");
    const onCheckAgain = mock(() => undefined);
    const view = wrap(
      <PhoneNoComputerOnboarding
        email="ana@exemplo.com"
        forceShowInstallStep
        onCheckAgain={onCheckAgain}
        platformOverride="ios"
      />,
    );

    // Step 1: Team
    expect(
      view.getByText("Sua equipe trabalha com você e para você"),
    ).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Continuar" }));

    // Step 2: Privacy
    expect(
      view.getByText("Por que o Turno roda no seu computador"),
    ).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Continuar" }));

    // Step 3: Home Screen install
    expect(view.getByText("Deixe o Turno na Tela de Início")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Continuar" }));

    // Step 4: Activate on computer
    expect(
      view.getByText("Abra o Turno no computador para ativar"),
    ).toBeTruthy();
    expect(view.getByText("ana@exemplo.com")).toBeTruthy();

    const mailLink = view.getByRole("link", {
      name: "Mandar link para o meu e-mail",
    });
    const href = mailLink.getAttribute("href") ?? "";
    expect(href).toStartWith("mailto:ana@exemplo.com?");
    expect(href).toContain(encodeURIComponent(TURNO_DOWNLOAD_URL));
    expect(view.queryByText("Aguardando seu computador")).toBeNull();

    fireEvent.click(
      view.getByRole("button", { name: "Já abri no computador" }),
    );
    expect(onCheckAgain).toHaveBeenCalledTimes(1);
  });

  test("triggers native share sheet when available and falls back to clipboard when unavailable", async () => {
    await i18n.changeLanguage("pt-BR");
    const shareMock = mock(async () => undefined);
    const writeTextMock = mock(async () => undefined);
    const originalShare = navigator.share;
    const originalClipboard = navigator.clipboard;

    try {
      Object.defineProperty(navigator, "share", {
        configurable: true,
        value: shareMock,
      });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: writeTextMock },
      });

      const view = wrap(
        <PhoneNoComputerOnboarding
          email="ana@exemplo.com"
          forceShowInstallStep
          initialStep="activate"
          onCheckAgain={() => undefined}
          platformOverride="ios"
        />,
      );

      fireEvent.click(
        view.getByRole("button", { name: "Enviar link para mim" }),
      );
      await Promise.resolve();
      expect(shareMock).toHaveBeenCalledTimes(1);
      expect(shareMock).toHaveBeenCalledWith({
        title: "Turno",
        text: "Instale o Turno no computador para ativar o celular:",
        url: TURNO_DOWNLOAD_URL,
      });

      // Fallback when navigator.share is unavailable
      Object.defineProperty(navigator, "share", {
        configurable: true,
        value: undefined,
      });
      fireEvent.click(
        view.getByRole("button", { name: "Enviar link para mim" }),
      );
      await Promise.resolve();
      expect(writeTextMock).toHaveBeenCalledWith(TURNO_DOWNLOAD_URL);
    } finally {
      Object.defineProperty(navigator, "share", {
        configurable: true,
        value: originalShare,
      });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: originalClipboard,
      });
    }
  });

  test("renders cleanly in English", async () => {
    await i18n.changeLanguage("en");
    const view = wrap(
      <PhoneNoComputerOnboarding
        email="alex@example.com"
        forceShowInstallStep
        initialStep="activate"
        onCheckAgain={() => undefined}
        platformOverride="ios"
      />,
    );
    expect(
      view.getByText("Open Turno on your computer to activate"),
    ).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Send link to myself" }),
    ).toBeTruthy();
  });
});
