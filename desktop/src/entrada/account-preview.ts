/**
 * A PRÉVIA DO PORTÃO (#449), para capturas.
 *
 * Só numa build de desenvolvimento, e só quando o endereço diz `?preview=account&state=…`. A janela
 * real pergunta a conta ao plugin; aqui a **fronteira** responde, que é o mesmo caminho que o produto
 * percorre — o componente não tem um prop de prévia nem um segundo desenho, e por isso a tela que se
 * fotografa é a tela que uma pessoa vê.
 *
 * `import.meta.env.DEV` é substituído por `false` no `vite build`, e o empacotador descarta o ramo.
 */
import {
  type Boundary,
  boundary,
  previewBoundary,
  swapBoundary,
} from "../tauri-boundary";
import { installNativePreview } from "./preview-native";
import { ACCOUNT_COMMANDS } from "./use-account-gate";

export type AccountPreviewState =
  /** Instalação nova: sem conta, o botão Entrar à vista. */
  | "sem-conta"
  /** O navegador aberto à espera: Entrar desactivado e Cancelar à vista. */
  | "esperando"
  /** Cada desfecho do login, na mesma porta. */
  | "unreachable"
  | "access-refused"
  | "sign-in-failed"
  /** Uma falha que a tela não conhece (`too-old`): tem de dizer alguma coisa, e não ficar muda. */
  | "too-old"
  /** Conta já ligada: o app segue. */
  | "com-conta";

const STATES: readonly AccountPreviewState[] = [
  "sem-conta",
  "esperando",
  "unreachable",
  "access-refused",
  "sign-in-failed",
  "too-old",
  "com-conta",
];

export function accountPreviewState(): AccountPreviewState | null {
  if (typeof window === "undefined") return null;
  const env = (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env;
  if (env?.DEV !== true) return null;
  const params = new URLSearchParams(window.location.search);
  if (params.get("preview") !== "account") return null;
  const state = params.get("state") as AccountPreviewState | null;
  return state && STATES.includes(state) ? state : "sem-conta";
}

/**
 * O QUE O `App` PEDE DEPOIS DE ENTRAR (#449, revisão 1, ponto 5).
 *
 * Com conta, a prévia desenhava um corpo vazio: o `App` monta o `Launch`, que pergunta `connection` e
 * `postgres_only` — a esta prévia, que respondia `null` a tudo. O `Launch` não reconhecia a resposta
 * como uma ligação e o `LocalSetup` ficava em `null` para sempre. Aqui responde o mínimo que o `App`
 * pede para chegar à primeira tela de preparação, que é o que a captura de `com-conta` tem de mostrar.
 */
function asRunningApp(command: string): unknown {
  switch (command) {
    case "connection":
      return { mode: "local", address: null, organizationId: null };
    case "postgres_only":
    case "windows_restart_pending":
    case "already_running":
      return false;
    case "default_root":
      return "/tmp/turno-preview";
    case "already_configured":
      return { values: {}, saved: {} };
    default:
      return null;
  }
}

/**
 * A OFERTA DE ATUALIZAÇÃO QUE A PRÉVIA DÁ (#449, revisão 1, aceite).
 *
 * O `UpdateOffer` chamava o Tauri directamente, e por isso nenhuma prévia lhe podia responder: o
 * cartão nunca aparecia numa captura, e o aceite "a oferta no portão E com conta" não tinha como ser
 * provado. Agora ele usa a fronteira, e a prévia responde o mesmo formato que o shell responde.
 */
export const PREVIEW_UPDATE = {
  version: "1.1.0-beta.8",
  current: "1.1.0-beta.7",
  installing: null,
  updatesItself: true,
  notes: JSON.stringify({
    pt: ["Entre com a sua conta Turno", "Pastas do computador corrigidas"],
    en: ["Sign in with your Turno account", "Computer folders fixed"],
  }),
};

/** Instala a fronteira que responde como o plugin responderia, e devolve o undo. */
export function installAccountPreview(state: AccountPreviewState): () => void {
  let linked = state === "com-conta";
  // `esperando` fica pendente para sempre: é assim que o Cancelar aparece.
  const waiting = state === "esperando";
  const failure =
    state === "unreachable" ||
    state === "access-refused" ||
    state === "sign-in-failed" ||
    state === "too-old"
      ? state
      : null;
  const installed = previewBoundary({
    invoke: async (command: string) => {
      if (command === ACCOUNT_COMMANDS.account)
        return {
          linked,
          ...(linked
            ? { identity: { id: "preview", email: "pessoa@turno.test" } }
            : {}),
        };
      if (command === ACCOUNT_COMMANDS.link) {
        if (waiting) return new Promise(() => {});
        if (failure) throw { said: failure, kind: failure };
        linked = true;
        return null;
      }
      if (command === ACCOUNT_COMMANDS.cancel) return null;
      if (command === "app_update_offer") return PREVIEW_UPDATE;
      if (command === "dismiss_app_update") return null;
      return asRunningApp(command);
    },
  }).install();
  const undoNative = installNativePreview((command, args) =>
    boundary().invoke(command, args),
  );
  return () => {
    undoNative();
    installed();
  };
}

/**
 * AS OUTRAS PRÉVIAS PASSAM PELO PORTÃO (#449, revisão 1, ponto 5).
 *
 * `?preview=setup&state=stalled` e as prévias da ligação desenham-se dentro do `App`, que agora está
 * atrás do portão: sem conta, todas caíam na entrada e as capturas da #445 mostravam a porta. Numa
 * build de desenvolvimento com uma dessas prévias pedida, a fronteira responde uma conta ligada — não
 * é um ecrã novo, é a resposta que a instalação verdadeira daria a quem já entrou.
 */
export function installLinkedAccountPreview(): () => void {
  const underneath = boundary();
  const undoNative = installNativePreview((command, args) =>
    underneath.invoke(command, args),
  );
  const undoSwap = swapBoundary({
    invoke: (<T>(command: string, args?: unknown) => {
      if (command === ACCOUNT_COMMANDS.account)
        return Promise.resolve({
          linked: true,
          identity: { id: "preview", email: "pessoa@turno.test" },
        } as T);
      if (command === ACCOUNT_COMMANDS.cancel)
        return Promise.resolve(null as T);
      return underneath.invoke<T>(command, args);
    }) as Boundary["invoke"],
    /*
     * O `listen` também passa para baixo: é pela fronteira de baixo que a prévia da preparação emite
     * `setup:progress`, e o ecrã tem de ouvir onde os eventos são emitidos.
     */
    listen: underneath.listen,
  });
  return () => {
    undoSwap();
    undoNative();
  };
}
