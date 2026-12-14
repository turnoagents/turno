import { type ReactNode, useEffect, useState } from "react";
import { App } from "./App";
import { AccountGate } from "./entrada/AccountGate";
import { useAccountGate } from "./entrada/use-account-gate";
import {
  type DesktopLocale,
  desktopLocale,
  installTranslation,
  LOCALE_CHANGED,
  setDesktopLocale,
} from "./i18n";
import { LocaleSwitch } from "./Problem";
import { isReconnectingPage, ReconnectingWindow } from "./ReconnectingWindow";
import { isShuttingDownPage, ShuttingDownWindow } from "./ShuttingDown";
import { isStatusPage, StatusWindow } from "./StatusWindow";
import { statusPreview, statusPreviewState } from "./status-preview";
import { watchOverlayTitleBar } from "./titlebar";
import { UpdateOffer } from "./UpdateOffer";

/**
 * The strip under the window's buttons on the macOS desktop (D2 #6).
 *
 * The desktop marks the page when it gives it the overlay title bar (`data-desktop-titlebar`), and
 * the setup window gets that style from `src-tauri`. Until it does, nothing is drawn and no screen
 * moves: marking the page by guesswork here would add a second empty row under the native band.
 * The strip is what makes a press in that row move the window; the screens' room comes from
 * styles.css.
 */
function TitleBarStrip() {
  const [overlay, setOverlay] = useState(false);
  useEffect(() => watchOverlayTitleBar(setOverlay), []);
  if (!overlay) return null;
  return (
    <div
      aria-hidden="true"
      className="desktop-titlebar-strip"
      data-tauri-drag-region=""
    />
  );
}

/*
 * The Status window's preview machine, resolved once: a development build only, and `null` in a
 * packaged one (`status-preview.ts`). Read here rather than inside the render so the component never
 * asserts a value that may be absent.
 */
const PREVIEW_STATE = statusPreviewState();
const STATUS_PREVIEW = PREVIEW_STATE ? statusPreview(PREVIEW_STATE) : null;

/**
 * O APP ATRÁS DO PORTÃO (#449). Sem conta, a entrada — e nada do app é montado, por isso nada baixa.
 */
function GatedApp({
  locale,
  localeSwitch,
}: {
  locale: DesktopLocale;
  localeSwitch: ReactNode;
}) {
  const { gate, enter, cancel } = useAccountGate();
  if (gate.at === "com-conta") return <App />;
  if (gate.at === "carregando")
    // Nothing is drawn while the answer is on its way: a flash of the door for somebody who is
    // already signed in would be worse than a blank moment.
    return null;
  return (
    <AccountGate
      gate={gate}
      locale={locale}
      localeSwitch={localeSwitch}
      onCancel={() => void cancel()}
      onEnter={() => void enter()}
    />
  );
}

/**
 * O IDIOMA DESTA JANELA, E QUEM O TROCA (#445).
 *
 * A TROCA NÃO REMONTA NADA. A primeira versão punha uma `key` no idioma para o React reescrever o
 * texto de origem; isso desmontava a preparação a meio, perdia a fase e o erro, deixava "Iniciar o
 * Turno" à vista e permitia um segundo `install_postgres` em paralelo (revisão do Atlas). Agora o
 * observador guarda o original de cada nó e **restaura-o ao desligar** (`installTranslation`), por
 * isso trocar de idioma é desligar e religar sobre a mesma árvore, com todo o estado onde estava.
 *
 * A chave é lida e escrita pelo seletor PT | EN no cabeçalho da preparação, na origem desta janela
 * (`tauri://localhost`), porque o `localStorage` do app (`http://127.0.0.1:<porta>`) é outro.
 */
export function Desktop() {
  const [locale, setLocale] = useState<DesktopLocale>(() => desktopLocale());

  useEffect(() => {
    const set = (next: Event) => {
      const detail = (next as CustomEvent<DesktopLocale>).detail;
      if (detail === "en" || detail === "pt-BR") setLocale(detail);
    };
    window.addEventListener(LOCALE_CHANGED, set);
    return () => window.removeEventListener(LOCALE_CHANGED, set);
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale === "pt-BR" ? "pt-BR" : "en";
    /*
     * English is the source, so `en` means "nothing translated": the previous observer restores the
     * original text as it unmounts. `pt-BR` installs it. Either way the tree, and every piece of
     * state in it, stays exactly where it was.
     */
    if (locale !== "pt-BR") return;
    return installTranslation(document.body);
  }, [locale]);

  return (
    <div className="desktop-window">
      {/* The ground every screen sits on; see `.backdrop` in styles.css. */}
      <div className="backdrop" aria-hidden="true" />
      <TitleBarStrip />
      {isShuttingDownPage(window.location.hash) ? (
        <ShuttingDownWindow />
      ) : isReconnectingPage(window.location.hash) ? (
        <ReconnectingWindow />
      ) : isStatusPage(window.location.hash) || STATUS_PREVIEW ? (
        <StatusWindow preview={STATUS_PREVIEW} />
      ) : (
        /*
         * THE ACCOUNT GATE COMES BEFORE THE APP (#449). `useAccountGate` reads `account` before
         * anything else is mounted, so a new installation shows the door and downloads nothing: no
         * `install_postgres`, no `start_stack`, no image.
         *
         * The window's own screens (Status, Shutting down) are outside the gate: they are how a
         * person reaches this Mac's software, and the Rust side already refuses the three navigations
         * into the app without an account.
         */
        <>
          {/*
            THE UPDATE OFFER IS OUTSIDE THE GATE, AND MOUNTED ONCE (#449, review 1, point 1). It
            used to be a prop the gate drew only beside the door: whoever had signed in never saw an
            update again, and the app of a signed-in person could not be updated at all. Here it is
            before the gate, so it is over the door and over the app alike.
          */}
          <UpdateOffer />
          <GatedApp
            locale={locale}
            localeSwitch={
              <LocaleSwitch
                locale={locale}
                onChange={(next) => {
                  setDesktopLocale(next);
                  window.dispatchEvent(
                    new CustomEvent(LOCALE_CHANGED, { detail: next }),
                  );
                  setLocale(next);
                }}
              />
            }
          />
        </>
      )}
    </div>
  );
}
