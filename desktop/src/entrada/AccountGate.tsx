import type { ReactNode } from "react";
import { ExternalLink } from "../ExternalLink";
import type { DesktopLocale } from "../i18n";
import {
  DoorStage,
  EntLogo,
  EntMarca,
  EntNotice,
  EntShell,
  spinner,
} from "./Entrada";
import type { Gate } from "./gate";
import { noteText } from "./gate";

/**
 * PARA ONDE VAI "PEDIR CONVITE" (#449, revisão 1, ponto 4).
 *
 * A versão anterior apontava para `app.turnoagents.com/sign?mode=signup`, que é a página de entrada
 * fechada por convite: quem ainda não tem conta batia numa porta trancada. O caminho do convidado é
 * a lista de espera do site, que é onde o convite é pedido — e em inglês a página é a `/en/`.
 *
 * O endereço vai por `ExternalLink`, que abre pelo `plugin:opener|open_url`: uma âncora `target=_blank`
 * não abre nada dentro da janela do Mac.
 */
export function inviteUrl(locale: DesktopLocale): string {
  return locale === "en"
    ? "https://turnoagents.com/en/#lista"
    : "https://turnoagents.com/#lista";
}

/**
 * A PORTA DA CONTA (#449), na primeira abertura.
 *
 * O CEO decidiu (22/11) que o app não abre o Turno sem uma conta ligada, e que depois de entrar uma
 * vez abre sem internet. Esta é a tela dessa decisão, e é o MESMO sistema visual da preparação
 * (`Entrada.tsx`, aprovado em #309/#304): não há ecrã novo, há um portão.
 *
 * O QUE ELA NÃO TEM, porque o CEO tirou: "Usar só neste computador, sem conta", "Usar um servidor
 * próprio", Microsoft e "Criar conta". O caminho do convidado cria a conta no navegador (`Pedir
 * convite`), e o Google e a senha ficam lá — a janela só chama `link_account`, sem argumento.
 *
 * A ESTRUTURA É A DO `Welcome` (#449, revisão 1, ponto 7). A primeira versão inventou três classes
 * que não existem em CSS nenhum (`ent-aviso-portao`, `ent-pedir`, `ent-btn auto`): o botão Entrar
 * saía pequeno à esquerda, "Pedir convite" flutuava sem borda e o aviso não tinha estilo de aviso.
 * Agora são as mesmas peças aprovadas: `ent-bloco` com os botões de largura cheia, `EntNotice` para o
 * que correu mal, `ent-estado` com o giro para a espera, e o rodapé `ent-pe` para o caminho do
 * convite.
 */
export function AccountGate({
  gate,
  locale,
  onEnter,
  onCancel,
  localeSwitch,
}: {
  gate: Gate;
  locale: DesktopLocale;
  onEnter: () => void;
  onCancel: () => void;
  localeSwitch: ReactNode;
}) {
  const waiting = gate.at === "esperando";
  const note = noteText(gate.at === "sem-conta" ? gate.note : null);
  return (
    /*
     * `main.ent-main` como na preparação (`Welcome.tsx`): `main` é o que põe a tela acima do
     * `.backdrop` (`z-index: 1`), que é fixo e cobre tudo o que não esteja numa camada acima. Sem
     * este `main`, o texto e o logo existiam no DOM e não eram pintados.
     */
    <main className="ent-main">
      <EntShell
        action={
          <>
            <EntLogo />
            <h1>Sign in to your Turno account</h1>
            <p className="ent-sub">
              {"Use the email that received the invitation."}
            </p>
            <div className="ent-bloco">
              {waiting ? (
                <>
                  <div className="ent-estado" role="status">
                    <span className="ent-ico">{spinner}</span>
                    <div>
                      <p>{"Waiting for you to finish in the browser…"}</p>
                    </div>
                  </div>
                  <button
                    className="ent-btn contorno"
                    onClick={onCancel}
                    type="button"
                  >
                    {"Cancel"}
                  </button>
                </>
              ) : (
                /*
                 * UM BOTÃO, E UM SÓ, no portão: Entrar. Google e senha acontecem no navegador, onde
                 * a pessoa já os tem; a janela nunca pede nem guarda credenciais.
                 */
                <button
                  className="ent-btn primario"
                  onClick={onEnter}
                  type="button"
                >
                  {"Sign in"}
                </button>
              )}
            </div>
            {/*
             * O AVISO, na peça aprovada (`EntNotice`): o mesmo desenho que a preparação usa para o
             * que correu mal, e não um parágrafo solto sem ícone nem cor.
             */}
            {note ? <EntNotice>{note}</EntNotice> : null}
            {/*
             * O caminho do convidado fica no rodapé, discreto, como "Use your own server" no
             * `Welcome`: é uma saída para quem ainda não tem conta, não a ação principal.
             */}
            <div className="ent-pe">
              <ExternalLink href={inviteUrl(locale)}>
                {"Ask for an invitation"}
              </ExternalLink>
            </div>
            {/*
             * O IDIOMA NO RODAPÉ, como a página "Sua conta está pronta" faz. No cabeçalho ele ficava
             * espremido entre o logo e o título (#449, revisão 1, ponto 9): o `EntLogo` é um bloco de
             * altura própria e um controlo ao lado dele troca as medidas da casca.
             */}
            <div className="ent-rodape-form">{localeSwitch}</div>
          </>
        }
        marca={
          /*
           * A legenda do painel é a frase aprovada do produto, com o palco do `Welcome`: o título é o
           * que o CEO escolheu para o Turno, e o texto é o que o painel sempre disse.
           */
          <EntMarca
            stage={<DoorStage />}
            text={"Delegate, approve and follow everything in one place."}
            title={"A team that works with you and for you."}
          />
        }
      />
    </main>
  );
}
