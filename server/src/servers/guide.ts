/**
 * Concise bilingual guide for setting up and managing an external Turno server (VPS) (#103).
 *
 * Read on demand by the `servers_guide` tool so the agent only loads the exact section it needs.
 * Product rule: by default, the server is the person's own computer. An external server is an
 * optional path under Servers > Add server > Other options.
 */

export const SERVER_GUIDE_TOPICS = [
  "overview",
  "requirements",
  "install",
  "ssh",
  "troubleshooting",
  "all",
] as const;

export type ServerGuideTopic = (typeof SERVER_GUIDE_TOPICS)[number];

export type ServerGuideLocale = "pt-BR" | "en";

const SECTIONS_PT: Record<Exclude<ServerGuideTopic, "all">, string> = {
  overview: [
    "## Servidor externo (visão geral)",
    "- **Padrão do Turno:** o servidor é o **próprio computador da pessoa**. Não force VPS quando o computador local resolve.",
    "- **Quando usar servidor externo:** quando a pessoa quer manter o Turno rodando 24h em uma máquina própria (VPS ou servidor dedicado).",
    "- **Onde encontrar na interface:** Servidores › Adicionar servidor › Outras opções.",
    "- **Alternativa gerenciada:** se a pessoa não quiser administrar uma VPS, existe o **Turno Cloud** em `/servers` (mencione com leveza, sem insistir).",
  ].join("\n"),

  requirements: [
    "## Requisitos mínimos da VPS",
    "- **Sistema operacional:** Ubuntu 22.04 LTS ou Ubuntu 24.04 LTS.",
    "- **CPU:** pelo menos 2 vCPUs.",
    "- **Memória RAM:** pelo menos 3,5 GB (recomendado 4 GB).",
    "- **Disco livre:** pelo menos 40 GB livres em `/`.",
    "- **Portas livres:** `80` e `443` (ou `8080` se instalar com `--no-domain`).",
    "- O instalador verifica esses requisitos **antes** de baixar ou subir o Docker e informa o motivo na tela se algo faltar.",
  ].join("\n"),

  install: [
    "## Como gerar e rodar o comando",
    "1. Use `servers_create_command` (ou peça para a pessoa gerar em Servidores › Adicionar servidor › Outras opções).",
    "2. O comando gerado usa um código de uso único (`TURNO_CLAIM`) que expira em 15 minutos e já inclui a URL da conta (`TURNO_ACCOUNT_URL`).",
    "3. O código vai via `stdin` (nunca em argumentos de linha de comando) para não aparecer em `ps`.",
    "4. Enquanto roda, acompanhe o progresso com `servers_status` (`waiting` › `installing` [`received` › `installing` › `linking`] › `registered` ou `failed`).",
    "5. Se o comando expirar ou já tiver sido usado, gere um novo com `servers_create_command`.",
  ].join("\n"),

  ssh: [
    "## SSH com Cofre e aprovação",
    "- **Nunca** peça nem aceite senha ou chave privada em texto puro no chat.",
    "- Peça para a pessoa salvar a chave privada SSH no **Cofre** (ex.: `VPS_SSH_KEY`) e informe apenas o nome do segredo (`secretName`) para `servers_run_ssh`.",
    "- Toda execução em `servers_run_ssh` e toda remoção em `servers_remove` exige **aprovação explícita** da pessoa antes de rodar.",
    "- Prefira comandos curtos, idempotentes e fáceis de auditar; evite imprimir segredos na saída.",
  ].join("\n"),

  troubleshooting: [
    "## Diagnóstico rápido",
    "- **Comando inválido ou expirado (410):** o código dura 15 minutos e só serve uma vez. Gere outro comando.",
    "- **Falha de requisitos (OS, CPU, RAM, disco ou porta ocupada):** leia a mensagem retornada em `servers_status`, libere a porta ou redimensione a VPS e rode um novo comando.",
    "- **Servidor não aparece na lista:** verifique `servers_status`; se o registro terminou, recarregue a lista ou confira se a conta conectada é a mesma que gerou o comando.",
    "- **Remover servidor antigo:** use `servers_remove` (com aprovação) ou remova pelo menu Servidores na interface.",
  ].join("\n"),
};

const SECTIONS_EN: Record<Exclude<ServerGuideTopic, "all">, string> = {
  overview: [
    "## External server (overview)",
    "- **Turno default:** the server is the **person's own computer**. Do not push a VPS when their local machine works.",
    "- **When to use an external server:** when the person wants Turno running 24/7 on a machine they manage (VPS or dedicated server).",
    "- **Where to find it in the UI:** Servers > Add server > Other options.",
    "- **Managed option:** if they prefer not to manage a VPS, **Turno Cloud** is available at `/servers` (mention gently, never push).",
  ].join("\n"),

  requirements: [
    "## Minimum VPS requirements",
    "- **Operating system:** Ubuntu 22.04 LTS or Ubuntu 24.04 LTS.",
    "- **CPU:** at least 2 vCPUs.",
    "- **RAM:** at least 3.5 GB (4 GB recommended).",
    "- **Free disk:** at least 40 GB free on `/`.",
    "- **Open ports:** `80` and `443` (or `8080` when installing with `--no-domain`).",
    "- The installer checks all requirements **before** installing Docker and reports the exact reason back to the UI if something is missing.",
  ].join("\n"),

  install: [
    "## How to create and run the install command",
    "1. Call `servers_create_command` (or have the person open Servers > Add server > Other options).",
    "2. The generated command carries a one-time claim (`TURNO_CLAIM`, valid for 15 minutes) and the account URL (`TURNO_ACCOUNT_URL`).",
    "3. The claim travels over `stdin`, never in process arguments, so it does not leak in `ps`.",
    "4. Track progress with `servers_status` (`waiting` > `installing` [`received` > `installing` > `linking`] > `registered` or `failed`).",
    "5. If the command expires or was already used, generate a fresh one with `servers_create_command`.",
  ].join("\n"),

  ssh: [
    "## SSH with Vault and approval",
    "- **Never** ask for or accept plaintext SSH passwords or private keys in chat.",
    "- Ask the person to save their SSH private key in the **Vault** (for example `VPS_SSH_KEY`) and pass only `secretName` to `servers_run_ssh`.",
    "- Both `servers_run_ssh` and `servers_remove` require **explicit user approval** before running.",
    "- Keep commands short, auditable, and never echo secrets to stdout.",
  ].join("\n"),

  troubleshooting: [
    "## Quick troubleshooting",
    "- **Command no longer valid (410):** claims last 15 minutes and can only be used once. Generate a new command.",
    "- **Preflight failure (OS, CPU, RAM, disk, or port in use):** inspect the failure message in `servers_status`, fix the host requirement, and run a new command.",
    "- **Server missing from list:** check `servers_status`; once registered, refresh the Servers menu and confirm you are signed into the same account.",
    "- **Remove an old server:** use `servers_remove` (with approval) or remove it from the Servers menu.",
  ].join("\n"),
};

function normaliseLocale(locale?: string): ServerGuideLocale {
  if (!locale) return "pt-BR";
  return locale.toLowerCase().startsWith("en") ? "en" : "pt-BR";
}

function normaliseTopic(topic?: string): ServerGuideTopic {
  if (!topic) return "all";
  const cleaned = topic.trim().toLowerCase();
  if ((SERVER_GUIDE_TOPICS as readonly string[]).includes(cleaned)) {
    return cleaned as ServerGuideTopic;
  }
  return "all";
}

export function readServerGuide(options?: {
  topic?: string;
  locale?: string;
}): string {
  const locale = normaliseLocale(options?.locale);
  const topic = normaliseTopic(options?.topic);
  const sections = locale === "en" ? SECTIONS_EN : SECTIONS_PT;

  if (topic === "all") {
    return [
      sections.overview,
      sections.requirements,
      sections.install,
      sections.ssh,
      sections.troubleshooting,
    ].join("\n\n");
  }
  return sections[topic];
}
