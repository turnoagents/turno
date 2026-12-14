import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { connectionPreviewState } from "./connection-preview";
import { Desktop } from "./Desktop";
import {
  accountPreviewState,
  installAccountPreview,
  installLinkedAccountPreview,
} from "./entrada/account-preview";
import { installSetupPreview, setupPreviewState } from "./setup-preview";
import "@fontsource-variable/inter";
import "./styles.css";
// After styles.css: the door resets the host's bare `button` rules and relies on coming later.
import "../../shared/entrada/entrada.css";

/**
 * A ENTRADA DA JANELA, E NADA MAIS (#445, r6).
 *
 * O `Desktop` vivia aqui, e o teste que o monta tinha de importar este ficheiro — que, ao importar,
 * monta a aplicação. Num processo que corre todos os ficheiros de teste (`bun test src`), o segundo
 * `createRoot` e a árvore montada por cima do `document` de outro teste derrubavam os ficheiros
 * seguintes, e a suíte perdia mais de cem testes enquanto cada ficheiro passava sozinho.
 *
 * A montagem é o único efeito deste módulo; quem quer o `Desktop` importa `./Desktop`.
 */

/*
 * THE SETUP PREVIEW, INSTALLED BEFORE ANYTHING RENDERS. It answers the `setup:progress` event and the
 * `install_postgres` call at the boundary, so the screen a capture shows is drawn by the same code a
 * real failing install draws with.
 */
/*
 * THE ACCOUNT GATE'S PREVIEW, INSTALLED BEFORE ANYTHING RENDERS (#449). It answers the account's
 * commands at the boundary, so the door a capture shows is the door a person meets.
 */
// `import.meta.env.DEV` here, not only inside: it is what lets `vite build` drop the preview.
const ACCOUNT_PREVIEW = import.meta.env.DEV ? accountPreviewState() : null;
if (ACCOUNT_PREVIEW) installAccountPreview(ACCOUNT_PREVIEW);

const SETUP_PREVIEW_STATE = setupPreviewState();
if (
  SETUP_PREVIEW_STATE === "stalled" ||
  SETUP_PREVIEW_STATE === "stalled-again" ||
  SETUP_PREVIEW_STATE === "installation-running"
)
  installSetupPreview(SETUP_PREVIEW_STATE);

/*
 * AS OUTRAS PRÉVIAS JÁ ENTRARAM (#449, revisão 1, ponto 5). As prévias da preparação e da ligação
 * desenham-se dentro do `App`, que passou a estar atrás do portão: sem isto caíam todas na entrada e
 * as capturas da #445 mostravam a porta em vez do ecrã que se queria fotografar. Instalado DEPOIS da
 * prévia da preparação, para ficar por cima dela e deixar passar as chamadas que não são da conta.
 */
if (
  import.meta.env.DEV &&
  !ACCOUNT_PREVIEW &&
  (SETUP_PREVIEW_STATE || connectionPreviewState())
)
  installLinkedAccountPreview();

/*
 * Monta a janela. Guardado por `document` porque este módulo pode ser importado num ambiente sem DOM.
 *
 * O `WeakSet` é para o recarregamento a quente do Vite, que avalia este módulo outra vez sobre o
 * mesmo nó: um segundo `createRoot` no mesmo contentor rebenta e a janela fica branca.
 */
const MOUNTED = new WeakSet<Element>();

if (typeof document !== "undefined") {
  const root = document.getElementById("root");
  if (!root)
    throw new Error("index.html has no #root for the window to render into.");
  if (!MOUNTED.has(root)) {
    MOUNTED.add(root);
    createRoot(root).render(
      <StrictMode>
        <Desktop />
      </StrictMode>,
    );
  }
}
