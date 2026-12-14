/**
 * THE WORDS ON THE PHONE, IN PORTUGUESE (`MOBILE-APP` #122).
 *
 * The app's screens were written with their sentences in English in the markup, and the rest of Turno
 * speaks pt-BR. This is a small dictionary rather than the web app's catalogue (`app/src/i18n`): the
 * phone has some 90 sentences of its own and importing 5.000 keys to read 90 would be carrying the
 * whole site into the app.
 *
 * `say("key", { name })` fills `{{name}}`; a key with no entry falls back to the key itself, so a
 * missing sentence shows as English rather than as an empty button.
 */
const pt: Record<string, string> = {
  Turno: "Turno",
  "Sign in to Turno": "Entre no Turno",
  Email: "E-mail",
  Password: "Senha",
  "Sign in": "Entrar",
  "Invalid email or password": "E-mail ou senha inválidos.",
  Tasks: "Tarefas",
  "Nothing needs you right now. When a Bot's check-in finds something for you, it shows up here.":
    "Nada precisa de você agora. Quando o check-in de um agente encontrar algo para você, aparece aqui.",
  "Sign in with your email and password.": "Entre com seu e-mail e senha.",
  "Welcome, {{name}}": "Olá, {{name}}",
  "Continue with your organization account.":
    "Continue com a conta da sua organização.",
  "Checking your session…": "Verificando sua sessão…",
  "Sign in with {{provider}}": "Entrar com {{provider}}",
  "Work email": "E-mail de trabalho",
  "Continue with organization": "Continuar com a organização",
  "Could not complete this action.": "Não foi possível concluir esta ação.",
  "Could not sign out.": "Não foi possível sair.",
  "Sign out": "Sair",
  "Needs you": "Precisa de você",
  "Questions and approvals": "Perguntas e aprovações",
  "Bots, routines and computers": "Agentes, rotinas e computadores",
  Memory: "Memória",
  "Enable notifications": "Ativar notificações",
  "Notifications enabled": "Notificações ativadas",
  Conversations: "Conversas",
  "No conversations yet. Create one in Turno on your computer.":
    "Nenhuma conversa ainda. Crie uma no Turno do seu computador.",
  "Older conversations": "Conversas anteriores",
  inactive: "inativa",
  "Connect to your Turno": "Conecte-se ao seu Turno",
  "Enter the address your Turno desktop shows, or scan its QR code.":
    "Digite o endereço que o Turno do seu computador mostra, ou leia o QR code.",
  "Server address": "Endereço do servidor",
  "For example, turno.seu-tailnet.ts.net":
    "Por exemplo, turno.seu-tailnet.ts.net",
  Connected: "Conectado",
  "Address not found": "Endereço não encontrado",
  "Code expired": "Código vencido",
  "Connect your Turno": "Conecte o seu Turno",
  "Your computer runs the agents. This phone is where you follow them.":
    "O seu computador roda os agentes. O celular é onde você os acompanha.",
  "Where do I find it?": "Onde acho?",
  "On the computer: Settings › This computer › Your phone.":
    "No computador: Configurações › Este computador › Seu celular.",
  "Type the address your computer shows.":
    "Digite o endereço que o computador mostra.",
  "Computer address": "Endereço do computador",
  "With or without https://": "Com ou sem https://",
  "Type the address to connect.": "Digite o endereço para conectar.",
  "Type the address": "Digitar o endereço",
  "Connecting to your computer. If it takes more than 15 seconds, we show the reason.":
    "Conectando ao seu computador. Se passar de 15 segundos, mostramos o motivo.",
  "That address did not answer. Check that the computer is on and Tailscale is open.":
    "Esse endereço não respondeu. Veja se o computador está ligado e com o Tailscale aberto.",
  "That code is no longer valid. Ask for a new one on the computer and scan again.":
    "Esse código já não vale mais. Peça um novo no computador e leia de novo.",
  "Done. Your conversations open next.":
    "Pronto. As suas conversas abrem em seguida.",
  Connect: "Conectar",
  "Scan QR code": "Ler o QR code",
  "Point the camera at the code on your computer.":
    "Aponte a câmera para o código no seu computador.",
  "Allow the camera to read the code.":
    "Permita o uso da câmera para ler o código.",
  "The address must start with https://":
    "O endereço precisa começar com https://",
  "That is not a valid address.": "Esse não é um endereço válido.",
  "Type the address.": "Digite o endereço.",
  "That code is not a Turno code.": "Esse código não é do Turno.",
  "Change server": "Trocar servidor",
  Back: "Voltar",
  Conversation: "Conversa",
  "Approval inbox": "Pedidos de aprovação",
  Bots: "Agentes",
  Bot: "Agente",
  Computer: "Computador",
  Routine: "Rotina",
  "Custom rules": "Regras",
  Plugins: "Recursos",
  Approve: "Aprovar",
  Deny: "Recusar",
  "Allow once": "Permitir uma vez",
  Send: "Enviar",
  Message: "Mensagem",
  "Loading…": "Carregando…",
  "Try again": "Tentar novamente",
  Refresh: "Atualizar",
  "Nothing here yet.": "Nada por aqui ainda.",
  "Take control": "Assumir o controle",
  "Give back to the Bot": "Devolver ao agente",
  "Notifications require a signed build on a phone.":
    "As notificações exigem uma versão assinada em um celular.",
  "Notification permission was not granted.":
    "A permissão de notificações não foi concedida.",
  "A Bot learned this": "Um agente aprendeu isto",
  "A conversation": "Uma conversa",
  "A deleted conversation. Change it from chat.":
    "Uma conversa excluída. Altere pelo chat.",
  "Add a rule": "Adicionar regra",
  "Add routine": "Adicionar rotina",
  "Add rule": "Adicionar regra",
  "Always allow this scope": "Sempre permitir neste escopo",
  "Any tool": "Qualquer ferramenta",
  "Ask before acting on my behalf": "Perguntar antes de agir por mim",
  "Auto-review low-risk actions": "Rever automaticamente ações de baixo risco",
  Backspace: "Apagar",
  "Bot computer screen": "Tela do computador do agente",
  "Checking who has control…": "Vendo quem está no controle…",
  "Checking…": "Verificando…",
  Confirm: "Confirmar",
  "Connected tools": "Ferramentas conectadas",
  "Control could not be requested.": "Não foi possível pedir o controle.",
  "Could not save your decision.": "Não foi possível salvar sua decisão.",
  "Could not send your answer.": "Não foi possível enviar sua resposta.",
  "Could not send your message.": "Não foi possível enviar sua mensagem.",
  Customize: "Personalizar",
  "Delete routine": "Excluir rotina",
  "Delete this memory?": "Excluir esta memória?",
  "Delete this routine?": "Excluir esta rotina?",
  "Edit memory": "Editar memória",
  "Enter it for the Bot": "Digite para o agente",
  "Finishing the Bot's current action before giving you control…":
    "Terminando a ação atual do agente antes de passar o controle…",
  Imported: "Importado",
  "It does no work for you, including routines, until you resume it.":
    "Ele não faz nada por você, nem rotinas, até você retomá-lo.",
  "It stops running and its history is removed.":
    "Ele para de rodar e o histórico é removido.",
  "Message this Bot": "Mensagem para o agente",
  "New memory": "Nova memória",
  "Open computer": "Abrir computador",
  "Opened on mobile.": "Aberto no celular.",
  "Pausing stops its running work for you and skips routines.":
    "Pausar interrompe o trabalho em andamento e pula as rotinas.",
  "Ready for review": "Pronto para revisão",
  "Remember this": "Lembrar disto",
  "Remove rule": "Remover regra",
  "Remove this rule?": "Remover esta regra?",
  "Return control to the Bot": "Devolver o controle ao agente",
  Routines: "Rotinas",
  "Run history": "Histórico de execuções",
  "Run now": "Executar agora",
  "Running…": "Executando…",
  "Scroll down": "Rolar para baixo",
  "Scroll up": "Rolar para cima",
  "Secret value": "Valor secreto",
  "Send answer": "Enviar resposta",
  "Sending…": "Enviando…",
  "Something your Bots should remember": "Algo que seus agentes devem lembrar",
  "Starting…": "Iniciando…",
  "Tap to click here": "Toque para clicar aqui",
  "Team rules": "Regras da equipe",
  "The Bot has control.": "O agente está no controle.",
  "The Bot is using a tool.": "O agente está usando uma ferramenta.",
  "The screen is not available right now.": "A tela não está disponível agora.",
  "This Bot": "Este agente",
  "Tool or app": "Ferramenta ou app",
  "Tool or app, such as gmail/send_email or *":
    "Ferramenta ou app, como gmail/send_email ou *",
  "Type into the focused field": "Digitar no campo em foco",
  "Type into the page": "Digitar na página",
  "Use this memory": "Usar esta memória",
  Working: "Trabalhando",
  "You have control. Tap the screen to click.":
    "Você está no controle. Toque na tela para clicar.",
  "You wrote this": "Você escreveu isto",
  "Your answer": "Sua resposta",
  "Your rules": "Suas regras",
  "Good news": "Boa notícia",
  "Not now": "Agora não",
  Resolved: "Resolvido",
  "Something went wrong.": "Algo deu errado.",
  Stop: "Parar",
  Resume: "Retomar",
  Pause: "Pausar",
  "No pending requests.": "Nenhum pedido pendente.",
  Active: "Ativa",
  "No routines yet.": "Nenhuma rotina ainda.",
  "No Bots yet. Create one in OpenBot on your computer.":
    "Nenhum agente ainda. Crie um no Turno do seu computador.",
  "Nothing remembered yet.": "Nada lembrado ainda.",
  Cancel: "Cancelar",
  Delete: "Excluir",
  Skills: "Habilidades",
  "No skills yet.": "Nenhuma habilidade ainda.",
  "No connected tools.": "Nenhuma ferramenta conectada.",
  "This routine no longer exists.": "Esta rotina não existe mais.",
  Schedule: "Frequência",
  "Next run": "Próxima execução",
  Instruction: "Instrução",
  "Reports in": "Relatórios em",
  "Turn on Active to run it.": "Ligue Ativa para executá-la.",
  "No runs yet": "Nenhuma execução ainda",
  "No rules yet.": "Nenhuma regra ainda.",
  "Every Bot": "Todos os agentes",
  "No connection to Turno. Check that your computer is on, awake and on the same Tailscale network.":
    "Sem conexão com o Turno. Confira se o seu computador está ligado, acordado e na mesma rede Tailscale.",
  "Connect to this Turno?": "Conectar a este Turno?",
  "The code names this address. Check it before connecting:":
    "O código aponta para este endereço. Confira antes de conectar:",
  "Connecting…": "Conectando…",
};

/**
 * WHAT A FAILED CALL SAYS ON THE PHONE. A browser's network error arrives in English and with no
 * explanation ("Failed to fetch"), which is not something a person can act on. The ones that come
 * from a server in words are passed through: the Turno API already says them in pt-BR.
 */
export function failureText(failure: unknown): string {
  const message =
    failure instanceof Error
      ? failure.message
      : typeof failure === "string"
        ? failure
        : "";
  if (/failed to fetch|network request failed|load failed/i.test(message))
    return say(
      "No connection to Turno. Check that your computer is on, awake and on the same Tailscale network.",
    );
  return say(message) || say("Could not complete this action.");
}

export function say(
  key: string,
  values?: Record<string, string | number>,
): string {
  const template = pt[key] ?? key;
  if (!values) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (whole, name: string) =>
    name in values ? String(values[name]) : whole,
  );
}
