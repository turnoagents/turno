/**
 * O PORTÃO DA CONTA (#449): a máquina de estados que fica entre a janela e o `App`.
 *
 * DECISÃO DO CEO (22/11): sem uma conta Turno ligada o app não abre o Turno; depois de entrar uma vez,
 * abre sem internet. O portão é de PRODUTO, não de proteção — o servidor local continua em
 * 127.0.0.1 para quem é dono do computador — e é por isso que ele vive na tela e não no servidor.
 *
 * A REGRA EM UMA LINHA: nada baixa antes do login. A tela lê `account` **antes** de montar o `App` ou
 * o `PostgresSetup`; uma instalação nova mostra a entrada e não chama `install_postgres`.
 *
 * O `kind` vem do contrato (`449-nexus/CONTRATO-TELA.md`) e tem hífen: `account-required`,
 * `sign-in-cancelled`, `unreachable`, `access-refused`, `sign-in-failed`. `account-required` vindo de
 * QUALQUER chamada vale como "sem conta", não como falha genérica — é o que o Rust responde quando
 * uma das três navegações encontra a janela sem conta.
 */

/** O `kind` de um `Problem` que o Rust devolve. Ausente numa falha que não o trouxe. */
export type GateFailure =
  | "sign-in-cancelled"
  | "unreachable"
  | "access-refused"
  | "sign-in-failed";

/** O que o comando `account` responde. */
export type Account = {
  linked: boolean;
  identity?: { id: string; email: string; name?: string };
};

export type Gate =
  /** Ainda a perguntar ao shell se há conta. Nada do app foi montado. */
  | { at: "carregando" }
  /** Sem conta: a entrada. `note` é o desfecho do último Entrar, quando houve um. */
  | { at: "sem-conta"; note: GateFailure | null }
  /** O navegador está aberto à espera do login. Cancelar está à vista desde o primeiro instante. */
  | { at: "esperando" }
  /** Há conta: o app segue como sempre. */
  | { at: "com-conta"; account: Account };

/**
 * O EVENTO DE UMA CHAMADA QUE PERDEU A CONTA (#449, revisão 1, ponto 6).
 *
 * `account-required` não é só um desfecho do login: é a resposta do Rust a qualquer uma das três
 * navegações quando a janela já não tem conta. O `App` ouve-a em `show_openbot` e diz aqui; o portão
 * volta à entrada e o app desmonta. Sem isto o botão "Mostrar o OpenBot" falhava e o app ficava
 * aberto com uma conta que o shell já não reconhece.
 */
export const ACCOUNT_REQUIRED_EVENT = "turno:account-required";

/** Diz ao portão que uma chamada respondeu `account-required`. Verdadeiro quando era essa. */
export function sayAccountRequired(problem: unknown): boolean {
  if (failureOf(problem) !== "account-required") return false;
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent(ACCOUNT_REQUIRED_EVENT));
  return true;
}

/**
 * A CONTA VEIO OU NÃO. Qualquer coisa que não seja um `linked: true` — incluindo um erro sem forma de
 * conta, uma shell antiga que não conhece o comando, ou um `account-required` — é "sem conta": o
 * portão fecha, e é isso que impede o app de abrir antes do login.
 *
 * A leitura inicial não tem frase: uma instalação nova não fez nada de errado, e uma shell antiga
 * também não é um erro que a pessoa possa corrigir.
 */
export function gateFor(answer: Account | null | undefined): Gate {
  return answer?.linked
    ? { at: "com-conta", account: answer }
    : { at: "sem-conta", note: null };
}

/**
 * O `kind` de uma falha, como o portão o lê. `account-required` não é desfecho de login: é a resposta
 * de outra chamada a dizer que a janela está sem conta, e o portão volta à entrada sem alarme.
 */
export function failureOf(
  problem: unknown,
): GateFailure | "account-required" | null {
  if (!problem || typeof problem !== "object") return null;
  const kind = (problem as { kind?: unknown }).kind;
  if (typeof kind !== "string") return null;
  switch (kind) {
    case "sign-in-cancelled":
    case "unreachable":
    case "access-refused":
    case "sign-in-failed":
    case "account-required":
      return kind;
    default:
      return null;
  }
}

/**
 * O que fazer depois de `link_account`:
 *
 *   - conta ligada → `com-conta`;
 *   - cancelado → volta ao botão Entrar, **sem alarme** (não é uma falha);
 *   - sem rede e recusado são desfechos distintos, e a tela diz cada um por si;
 *   - qualquer outra coisa — um `kind` que a tela não conhece (`too-old`, `credential-store`,
 *     `session-ended`, `not-openbot`), uma string, ou nenhum `kind` — é "não foi possível entrar".
 *
 * O ÚLTIMO CASO É O QUE FALTAVA (#449, revisão 1, ponto 2). A primeira versão tratava um erro sem
 * `kind` conhecido como "sem conta, sem frase": a pessoa clicava Entrar, o navegador não abria, e
 * nada acontecia na janela. `too-old` é o caso do servidor ainda não atualizado, e é frequente o
 * bastante para não poder ficar mudo.
 */
export function afterLink(
  result: Account | null | undefined,
  problem: unknown,
): Gate {
  const failure = failureOf(problem);
  if (failure === "account-required") return { at: "sem-conta", note: null };
  if (failure === "sign-in-cancelled")
    // Cancelar é uma escolha, não um erro: sem frase, e o botão Entrar volta.
    return { at: "sem-conta", note: null };
  if (failure) return { at: "sem-conta", note: failure };
  if (problem !== null && problem !== undefined)
    return { at: "sem-conta", note: "sign-in-failed" };
  // O comando respondeu, mas não trouxe conta: entrou ninguém, e dizer o contrário seria mentir.
  if (!result?.linked) return { at: "sem-conta", note: "sign-in-failed" };
  return gateFor(result);
}

/**
 * A frase de cada desfecho, em inglês porque é a fonte (`pt-BR.ts` traduz). Nada aqui promete que o
 * Turno "só age com o seu sim", e a falta de rede não é tratada como login errado.
 *
 * A frase do acesso recusado diz o que fazer (entrar com o e-mail do convite): a anterior só
 * constatava a recusa (#449, revisão 1, ponto 10).
 */
export const NOTE_SAID: Record<GateFailure, string> = {
  unreachable: "No connection. Try again.",
  "access-refused":
    "This account doesn't have access. Sign in with the email from your invitation.",
  "sign-in-failed": "Couldn't sign in. Try again.",
  // Cancelar não tem frase: volta-se ao botão Entrar, sem alarme.
  "sign-in-cancelled": "",
};

/** A frase que a tela mostra para um desfecho; vazia quando não há nada a dizer (cancelar). */
export function noteText(note: GateFailure | null): string {
  if (note === null) return "";
  return NOTE_SAID[note];
}
