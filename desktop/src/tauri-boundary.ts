/*
 * O `@tauri-apps/api` é importado aqui num sítio só, e ESTE módulo é importado por quem precisa da
 * fronteira. Um teste que o substitua tem de exportar tudo o que o módulo real exporta — o
 * `transformCallback` incluído — ou os ficheiros seguintes morrem com `Export named 'transformCallback'
 * not found` (#445, r6).
 */
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";

/**
 * A FRONTEIRA COM O SHELL NATIVO, NUM SÍTIO SÓ (#445).
 *
 * O app fala com o shell por duas chamadas: `invoke` (pedir) e `listen` (receber). Até aqui cada
 * ecrã as importava diretamente, e por isso o preview de desenvolvimento não tinha onde se pôr sem
 * dar ao componente um prop que o produto nunca passa — e um preview que desenha um ecrã por um
 * caminho que a instalação real não percorre não prova nada.
 *
 * Aqui há uma camada: o produto usa isto, e o preview substitui-a com `install()` antes de montar.
 * O ecrã continua a fazer as mesmas duas chamadas, pela ordem em que as faz.
 */
export type Boundary = {
  invoke: <T>(command: string, args?: unknown) => Promise<T>;
  listen: <T>(
    event: string,
    handler: (payload: T) => void,
  ) => Promise<() => void>;
};

const native: Boundary = {
  invoke: <T>(command: string, args?: unknown) =>
    tauriInvoke<T>(command, args as never),
  listen: async <T>(event: string, handler: (payload: T) => void) => {
    const stop = await tauriListen<T>(event, (message) =>
      handler(message.payload as T),
    );
    return stop;
  },
};

let current: Boundary = native;

/** A fronteira em uso. O produto chama sempre isto, nunca o Tauri diretamente. */
export function boundary(): Boundary {
  return current;
}

/** Substitui a fronteira e devolve o undo. Usado pelo preview de desenvolvimento, e pelos testes. */
export function swapBoundary(next: Boundary): () => void {
  const previous = current;
  current = next;
  return () => {
    current = previous;
  };
}

/**
 * O preview responde como o shell responderia, e emite os eventos pelo mesmo caminho: um `listen`
 * do ecrã recebe o que este `emit` manda, sem tocar no componente.
 */
export type PreviewBoundary = Boundary & {
  emit: (event: string, payload: unknown) => void;
  install: () => () => void;
};

export function previewBoundary(options: {
  invoke: (command: string, args?: unknown) => Promise<unknown>;
}): PreviewBoundary {
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  const self: PreviewBoundary = {
    invoke: ((command: string, args?: unknown) =>
      options.invoke(command, args)) as Boundary["invoke"],
    listen: async (event, handler) => {
      const set = handlers.get(event) ?? new Set();
      set.add(handler as (payload: unknown) => void);
      handlers.set(event, set);
      return () => {
        set.delete(handler as (payload: unknown) => void);
      };
    },
    emit: (event, payload) => {
      for (const handler of handlers.get(event) ?? []) handler(payload);
    },
    install: () => swapBoundary(self),
  };
  return self;
}
