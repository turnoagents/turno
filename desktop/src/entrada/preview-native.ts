/**
 * O SHELL NATIVO SIMULADO, para as prévias de desenvolvimento (#449).
 *
 * A fronteira (`tauri-boundary.ts`) cobre as chamadas do produto, mas o `@tauri-apps/api` continua a
 * ser importado diretamente por alguns módulos (`listen` da preparação, `CheckForUpdates`, a
 * telemetria). Com conta, o `App` monta e chama esses módulos: sem `__TAURI_INTERNALS__` o
 * `@tauri-apps/api` rebenta com `Cannot read properties of undefined (reading 'transformCallback')`,
 * e a captura sai com um erro de página em vez do ecrã.
 *
 * Isto é o mesmo shim que o medidor do Atlas injeta na página, aqui instalado pela própria prévia —
 * só numa build de desenvolvimento, e só quando já há uma fronteira de prévia instalada, para nunca
 * haver dois caminhos para o mesmo comando. O `invoke` do shim passa pela fronteira, que é quem sabe
 * responder; a recursão é impossível porque a fronteira instalada não é a nativa.
 */
const FLAG = "__turnoPreviewNative";

type Internals = {
  metadata: {
    currentWindow: { label: string };
    currentWebview: { label: string; windowLabel: string };
  };
  transformCallback: (callback: (payload: unknown) => void) => number;
  unregisterCallback: (id: number) => void;
  convertFileSrc: (path: string) => string;
  invoke: (command: string, args?: unknown) => Promise<unknown>;
};

/** Instala o shim, uma vez, e devolve o undo. Sem efeito fora de uma prévia. */
export function installNativePreview(
  invoke: (command: string, args?: unknown) => Promise<unknown>,
): () => void {
  if (typeof window === "undefined") return () => {};
  const holder = window as unknown as Record<string, unknown>;
  if (holder[FLAG]) return () => {};
  holder[FLAG] = true;
  const before = holder.__TAURI_INTERNALS__;
  let next = 0;
  const callbacks = new Map<number, (payload: unknown) => void>();
  const internals: Internals = {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main", windowLabel: "main" },
    },
    transformCallback: (callback) => {
      const id = ++next;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback: (id) => {
      callbacks.delete(id);
    },
    convertFileSrc: (path) => path,
    /*
     * `plugin:event|listen` e `|unlisten` são do próprio Tauri: respondem sem evento nenhum, que é o
     * que uma captura precisa — os ecrãs desenham o que já sabem e esperam por um `setup:progress`
     * que a prévia da preparação emite pela fronteira.
     */
    invoke: (command, args) => {
      if (
        command === "plugin:event|listen" ||
        command === "plugin:event|unlisten"
      )
        return Promise.resolve(null);
      return invoke(command, args);
    },
  };
  holder.__TAURI_INTERNALS__ = internals;
  // O plugin de eventos tem o seu próprio registo de ouvintes; sem ele o `listen` lança.
  holder.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  return () => {
    holder[FLAG] = false;
    holder.__TAURI_INTERNALS__ = before;
    holder.__TAURI_EVENT_PLUGIN_INTERNALS__ = undefined;
  };
}
