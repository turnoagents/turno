import i18n from "@/i18n";
import type { SetupRow } from "@/lib/setup/queries";

/** The server sends prose, not the parameters used to produce it. Match only known sentences;
 * preserve unknown advice verbatim instead of hiding or changing its meaning. */
const rules: Record<string, [RegExp, string][]> = {
  "*": [
    [
      /^It's set up but hasn't been checked yet\.$/,
      "Está configurado, mas ainda não foi verificado.",
    ],
    [/^Connected\.$/, "Conectado."],
    [/^Ready\.$/, "Pronto."],
    [/^Optional\.$/, "Opcional."],
  ],
  intelligence: [
    [
      /^Keeps your conversations and skills\.$/,
      "Guarda suas conversas e habilidades.",
    ],
    [
      /^Keeps your conversations and what (.+) remembers\.$/,
      "Guarda suas conversas e o que $1 lembra.",
    ],
    [
      /^Conversations are stored locally in this deployment\.$/,
      "As conversas são armazenadas localmente nesta instalação.",
    ],
    [
      /^(.+) couldn't reach its back end\. Check its address and key\.$/,
      "$1 não conseguiu acessar o servidor. Confira o endereço e a chave.",
    ],
    [
      /^The back end has no valid licence\. Set COPILOTKIT_LICENSE_TOKEN on the back end's own deployment\.$/,
      "O servidor não tem uma licença válida. Configure COPILOTKIT_LICENSE_TOKEN na instalação do servidor.",
    ],
    [
      /^The back end's licence has expired\. Renew it and replace COPILOTKIT_LICENSE_TOKEN on the back end's deployment\.$/,
      "A licença do servidor expirou. Renove-a e substitua COPILOTKIT_LICENSE_TOKEN na instalação do servidor.",
    ],
    [
      /^The back end couldn't confirm this project's licence\. Check again in a few minutes\.$/,
      "O servidor não conseguiu confirmar a licença deste projeto. Verifique novamente em alguns minutos.",
    ],
    [
      /^The back end says this deployment's licence isn't active\.$/,
      "O servidor informa que a licença desta instalação não está ativa.",
    ],
    [
      /^The back end says this deployment's licence isn't active\. Memory stays off until it is\.$/,
      "O servidor informa que a licença desta instalação não está ativa. A memória permanece desligada até sua ativação.",
    ],
    [
      /^The back end didn't confirm this deployment's licence\. Check again in a few minutes\.$/,
      "O servidor não confirmou a licença desta instalação. Verifique novamente em alguns minutos.",
    ],
  ],
  model: [
    [/^Lets (.+) answer you\.$/, "Permite que $1 responda."],
    [
      /^Without a model key, (.+) can't answer\.$/,
      "Sem uma chave de modelo, $1 não consegue responder.",
    ],
    [
      /^(.+) refused the model key, so (.+) can't answer\.$/,
      "$1 recusou a chave do modelo; $2 não consegue responder.",
    ],
    [
      /^The model key can't use (.+), so (.+) can't answer\.$/,
      "A chave não permite usar $1; $2 não consegue responder.",
    ],
    [
      /^The key is set\. (.+) can't check a custom endpoint\.$/,
      "A chave está configurada. $1 não consegue verificar um endereço personalizado.",
    ],
    [
      /^The key is set but hasn't been checked\. Check again to ask (.+)\.$/,
      "A chave está configurada, mas ainda não foi verificada. Verifique novamente para consultar $1.",
    ],
  ],
  computer: [
    [
      /^(Bots|Agents) can browse the web and work with files\.$/,
      "Os agentes podem navegar na web e trabalhar com arquivos.",
    ],
    [
      /^It's set up\. A computer starts when (a Bot|an agent) first needs one\.$/,
      "Está configurado. Um computador inicia quando um agente precisa dele.",
    ],
    [
      /^Without it, (Bots|agents) can't browse the web or work with files\.$/,
      "Sem ele, os agentes não podem navegar na web ou trabalhar com arquivos.",
    ],
  ],
  apps: [
    [
      /^You can connect more apps than the ones (.+) comes with\.$/,
      "Você pode conectar mais aplicativos além dos incluídos em $1.",
    ],
    [
      /^People can connect more apps than the ones an admin adds\.$/,
      "As pessoas podem conectar mais aplicativos além dos adicionados pelo administrador.",
    ],
    [
      /^Without it, you can connect only the apps (.+) comes with\.$/,
      "Sem isso, você só pode conectar os aplicativos incluídos em $1.",
    ],
    [
      /^Without it, people can connect only the apps an admin adds\.$/,
      "Sem isso, as pessoas só podem conectar os aplicativos adicionados pelo administrador.",
    ],
  ],
  chat: [
    [
      /^People can talk to (.+) in Slack and Microsoft Teams\.$/,
      "As pessoas podem conversar com $1 no Slack e no Microsoft Teams.",
    ],
    [
      /^Without it, people can talk to (.+) only here\.$/,
      "Sem isso, as pessoas só podem conversar com $1 aqui.",
    ],
  ],
};
const MEMBER_DETAIL = "Your admin sets this up.";

export function translatedDetail(row: SetupRow): string {
  if (row.detail === MEMBER_DETAIL)
    return i18n.resolvedLanguage === "pt-BR"
      ? "Seu administrador precisa ativar este recurso."
      : "Your admin needs to activate this.";
  if (i18n.resolvedLanguage !== "pt-BR") return row.detail;
  const match = [...(rules["*"] ?? []), ...(rules[row.id] ?? [])].find(
    ([pattern]) => pattern.test(row.detail),
  );
  return match ? row.detail.replace(match[0], match[1]) : row.detail;
}
