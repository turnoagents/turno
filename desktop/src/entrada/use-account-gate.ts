import { useCallback, useEffect, useRef, useState } from "react";
import { boundary } from "../tauri-boundary";
import {
  ACCOUNT_REQUIRED_EVENT,
  type Account,
  afterLink,
  failureOf,
  type Gate,
  gateFor,
} from "./gate";

/**
 * Os comandos da CONTA, com o nome exacto que o plugin tem (#449, adendo do Atlas).
 *
 * O contrato lista-os curtos (`account`, `link_account`, …), mas no plugin eles estão registados com
 * o prefixo `plugin:openbot-desktop|`. Com o nome curto a tela funciona na prévia — a fronteira
 * responde a qualquer string — e falha no app real. O nome fica aqui, num sítio só, e um teste
 * confere-o palavra por palavra.
 */
export const ACCOUNT_COMMANDS = {
  account: "plugin:openbot-desktop|account",
  link: "plugin:openbot-desktop|link_account",
  cancel: "plugin:openbot-desktop|cancel_link_account",
  signOut: "plugin:openbot-desktop|sign_out_account",
} as const;

/**
 * O PORTÃO, DO LADO DA JANELA (#449).
 *
 * Lê `account` uma vez, antes de o `App` ou o `PostgresSetup` serem montados — é isso, e não o
 * `show_openbot`, que decide se a tela de entrada aparece e se nada é baixado.
 *
 * `account-required` vindo de qualquer chamada volta a esta tela: é a resposta do Rust quando uma das
 * três navegações encontra a janela sem conta, e não um erro de rede nem de login. O `App` avisa por
 * `ACCOUNT_REQUIRED_EVENT`, e é o mesmo caminho que o Cancelar usa.
 */
export function useAccountGate(): {
  gate: Gate;
  enter: () => Promise<void>;
  cancel: () => Promise<void>;
} {
  const [gate, setGate] = useState<Gate>({ at: "carregando" });
  const alive = useRef(true);
  const asked = useRef(false);
  /*
   * A TENTATIVA DE ENTRAR, CONTADA (#449, revisão 1, ponto 3).
   *
   * As duas chamadas — Entrar e Cancelar — mexem no mesmo estado, e o navegador pode responder à
   * primeira depois de a pessoa já ter cancelado e pedido para entrar outra vez: a promessa antiga
   * resolvia "cancelado" e tirava a segunda de "esperando", e o Cancelar desaparecia com o navegador
   * aberto. Cada tentativa tem um número; só a actual escreve no portão.
   */
  const attempt = useRef(0);

  useEffect(() => {
    alive.current = true;
    if (asked.current) return;
    asked.current = true;
    void boundary()
      .invoke<Account>(ACCOUNT_COMMANDS.account)
      .then((answer) => {
        if (alive.current) setGate(gateFor(answer));
      })
      .catch((problem) => {
        if (!alive.current) return;
        // A shell too old to know the command, or a read that failed: no account, and the door stays
        // shut — which is the whole point of the gate. `account-required` lands here too.
        setGate(gateFor(null));
        void failureOf(problem);
      });
    return () => {
      alive.current = false;
    };
  }, []);

  const enter = useCallback(async () => {
    const mine = ++attempt.current;
    setGate({ at: "esperando" });
    try {
      await boundary().invoke(ACCOUNT_COMMANDS.link);
      const answer = await boundary().invoke<Account>(ACCOUNT_COMMANDS.account);
      // Cancelled, or asked again while this was in the browser: this answer is stale.
      if (alive.current && attempt.current === mine)
        setGate(afterLink(answer, null));
    } catch (problem) {
      if (alive.current && attempt.current === mine)
        setGate(afterLink(null, problem));
    }
  }, []);

  const cancel = useCallback(async () => {
    // The attempt in the browser is over the moment Cancelar is pressed: its answer means nothing.
    attempt.current += 1;
    /*
     * Cancelar responde na hora: o comando do Rust só levanta a bandeira, e a tela não espera pelo
     * navegador para voltar ao botão Entrar. Se ele falhar, o botão volta na mesma.
     */
    void boundary()
      .invoke(ACCOUNT_COMMANDS.cancel)
      .catch(() => undefined);
    setGate({ at: "sem-conta", note: null });
  }, []);

  /*
   * UMA CHAMADA PERDEU A CONTA (#449, revisão 1, ponto 6): o app desmonta e a entrada volta. Sem
   * frase — a pessoa não fez nada de errado, o shell é que já não a reconhece.
   */
  useEffect(() => {
    const back = () => {
      attempt.current += 1;
      setGate({ at: "sem-conta", note: null });
    };
    window.addEventListener(ACCOUNT_REQUIRED_EVENT, back);
    return () => window.removeEventListener(ACCOUNT_REQUIRED_EVENT, back);
  }, []);

  return { gate, enter, cancel };
}
