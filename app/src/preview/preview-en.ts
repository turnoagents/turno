/**
 * The preview's fixtures in English (`?lang=en`). The keys are the Portuguese strings the fixtures
 * are written in; a string with no entry shows as written. The product's own components (composer,
 * decision card, model menu, sidebar labels) take their English from the app's `i18n`.
 */
export const EN_TEXT: Record<string, string> = {
  // agents and states
  Líder: "Lead",
  Atendimento: "Support",
  Comercial: "Sales",
  Financeiro: "Finance",
  Marketing: "Marketing",
  Trabalhando: "Working",
  "Aguardando você": "Waiting for you",
  Concluído: "Done",
  "está organizando": "is organizing",
  "Aprovado por Marina": "Approved by Marina",
  "Recusado por Marina": "Declined by Marina",
  "Claude da Marina": "Marina's Claude",
  "ChatGPT da Marina": "Marina's ChatGPT",
  Fechamento: "Closing",
  Campanha: "Campaign",
  "Anotado. Já estou cuidando disso e volto com o próximo passo.":
    "Noted. I'm on it and I'll come back with the next step.",

  [`Comparando as fontes
Oito páginas, de web.dev a en.wikipedia.org: todas concordam que a passkey entra ao lado da senha.

Separando o que muda
Só o segundo caminho confiável decide se a senha pode sair.`]: `Comparing the sources
Eight pages, from web.dev to en.wikipedia.org: they all agree the passkey goes beside the password.

Separating what changes
Only a reliable second way in decides whether the password can go.`,
  "Confere a página do Google para mim.": "Check the Google page for me.",
  // Nina, the research fixture (#457)
  // The agent's own role, which `agentOptions` runs through `tx` like every other fixture string.
  Pesquisa: "Research",
  "Como lançar passkeys sem trancar ninguém do lado de fora?":
    "How do we roll out passkeys without locking anyone out?",
  "Passkeys entram ao lado do que já existe, nunca no lugar: ofereça logo depois que a pessoa provar quem é, e deixe o navegador preencher. Faça a senha opcional só quando a conta tiver um segundo caminho confiável.":
    "Add passkeys next to what already exists instead of replacing it. Offer one right after someone has proven who they are, and let the browser surface them through autofill. Only make passwords optional once an account has a reliable second way in.",

  // Lia
  "Lia, fecha o relatório de outubro até sexta. Puxa as vendas, confere os e-mails dos clientes e avisa quem estiver atrasado.":
    "Lia, close the October report by Friday. Pull the sales, check the customers' emails and tell me who is late.",
  "Combinado. Vou dividir com o time.": "Got it. I'll split it with the team.",
  "Clara consultou a planilha de outubro":
    "Clara checked the October spreadsheet",
  "Vendas e metas": "Sales and targets",
  "Ana leu os e-mails dos clientes": "Ana read the customers' emails",
  "Conversas da semana": "This week's conversations",
  "Clara preparou os lembretes de cobrança":
    "Clara prepared the payment reminders",
  "3 clientes em atraso": "3 customers overdue",
  "Registrei o resumo do mês": "I saved the month's summary",
  "Relatório de outubro": "October report",
  "O relatório está no Notion. Três clientes estão em atraso, R$ 4.870 no total. Os lembretes estão prontos, mas só envio com o seu sim.":
    "The report is in Notion. Three customers are overdue, R$ 4,870 in total. The reminders are ready, but I only send them with your yes.",
  "Enviar os lembretes de cobrança?": "Send the payment reminders?",
  "Nada foi enviado ainda. A Lia envia pelo WhatsApp da empresa.":
    "Nothing has been sent yet. Lia sends them from the company's WhatsApp.",
  Clientes: "Customers",
  "Padaria Silva, Oficina Lemos e Estúdio Aurora":
    "Padaria Silva, Oficina Lemos and Estúdio Aurora",
  Canal: "Channel",
  Texto: "Text",
  "Lembrete amigável de pagamento": "Friendly payment reminder",
  "Enviar lembretes": "Send reminders",
  "A Lia envia os 3 lembretes e avisa o time.":
    "Lia sends the 3 reminders and tells the team.",
  "Não enviar": "Don't send",
  "Nada é enviado; a Lia pode ajustar o texto.":
    "Nothing is sent; Lia can adjust the text.",
  "Enviou 3 lembretes de cobrança": "Sent 3 payment reminders",
  "Padaria Silva, Oficina Lemos, Estúdio Aurora":
    "Padaria Silva, Oficina Lemos, Estúdio Aurora",
  "Pronto, enviei os 3 lembretes. Aviso você assim que pagarem.":
    "Done, I sent the 3 reminders. I'll tell you as soon as they pay.",
  "Combinado, não enviei nada. Quer que eu deixe o texto mais curto antes?":
    "Got it, I sent nothing. Want me to shorten the text first?",

  // Ana
  "Ana, como está o atendimento hoje?": "Ana, how is support going today?",
  "Respondeu 12 clientes": "Replied to 12 customers",
  "Prazos e entregas": "Deadlines and deliveries",
  "Consultou a base de respostas": "Checked the answers base",
  "Política de trocas": "Exchange policy",
  "Respondi todo mundo. Sobrou um caso para você: a Padaria Silva quer trocar um pedido fora do prazo.":
    "I replied to everyone. One case is left for you: Padaria Silva wants to exchange an order past the deadline.",
  "Aceitar a troca fora do prazo?": "Accept the exchange past the deadline?",
  "A Padaria Silva é cliente há 3 anos. O pedido venceu há 4 dias.":
    "Padaria Silva has been a customer for 3 years. The order expired 4 days ago.",
  Cliente: "Customer",
  Pedido: "Order",
  "Nº 1.284": "No. 1,284",
  "Aceitar a troca": "Accept the exchange",
  "A Ana avisa o cliente e abre a troca.":
    "Ana tells the customer and opens the exchange.",
  "Manter a política": "Keep the policy",
  "A Ana explica a política de trocas com educação.":
    "Ana explains the exchange policy politely.",
  "Avisou a Padaria Silva": "Told Padaria Silva",
  "Troca aceita": "Exchange accepted",
  "Avisei a Padaria Silva e abri a troca. Eles agradeceram.":
    "I told Padaria Silva and opened the exchange. They said thanks.",
  "Explicou a política de trocas": "Explained the exchange policy",
  "Expliquei a política com cuidado e ofereci 10% na próxima compra.":
    "I explained the policy carefully and offered 10% off the next purchase.",

  // Bruno
  "Bruno, o que está parado no funil?": "Bruno, what is stuck in the funnel?",
  "Encontrou 4 propostas sem resposta": "Found 4 proposals with no reply",
  "Há mais de 7 dias": "For more than 7 days",
  "Escreveu um retorno para cada uma": "Wrote a follow-up for each one",
  "Com a proposta anexa": "With the proposal attached",
  "Quatro propostas esfriaram. A maior pediu o checklist de segurança no dia 2 e não recebeu. Escrevi os retornos e anexei o checklist.":
    "Four proposals went cold. The biggest one asked for the security checklist on the 2nd and never got it. I wrote the follow-ups and attached the checklist.",
  "Enviar os 4 retornos por e-mail?": "Send the 4 follow-ups by email?",
  "Cada e-mail cita a proposta e pergunta o próximo passo.":
    "Each email cites the proposal and asks for the next step.",
  Propostas: "Proposals",
  "4, somando R$ 38.600": "4, totaling R$ 38,600",
  Anexo: "Attachment",
  "Checklist de segurança": "Security checklist",
  "Enviar retornos": "Send follow-ups",
  "O Bruno envia e acompanha as respostas.":
    "Bruno sends them and follows the replies.",
  "Os rascunhos ficam no Gmail para você revisar.":
    "The drafts stay in Gmail for you to review.",
  "Enviou 4 retornos": "Sent 4 follow-ups",
  "Propostas paradas": "Stalled proposals",
  "Enviados. Aviso você quando alguém responder.":
    "Sent. I'll tell you when someone replies.",
  "Ok, deixei os 4 rascunhos no Gmail para você revisar.":
    "OK, I left the 4 drafts in Gmail for you to review.",

  // Clara
  "Clara, quanto falta receber este mês?":
    "Clara, how much is left to receive this month?",
  "Somou os boletos em aberto": "Added up the open invoices",
  Outubro: "October",
  "Leu os comprovantes recebidos": "Read the receipts received",
  "Últimos 7 dias": "Last 7 days",
  "Faltam R$ 12.340 em 9 boletos. Três já venceram e estão com a Lia para a cobrança.":
    "R$ 12,340 is left across 9 invoices. Three are overdue and are with Lia for collection.",

  // Davi
  "Davi, prepara os posts da semana.": "Davi, prepare this week's posts.",
  "Leu o calendário de conteúdo": "Read the content calendar",
  "Semana 46": "Week 46",
  "Montou 3 artes no modelo da marca": "Built 3 designs on the brand template",
  "Feed e stories": "Feed and stories",
  "Os 3 posts estão prontos no Canva. Quer revisar antes de eu agendar?":
    "The 3 posts are ready in Canva. Want to review them before I schedule?",

  // panels
  Rotinas: "Routines",
  "Tarefas que os agentes fazem sozinhos, no horário certo.":
    "Tasks the agents do on their own, at the right time.",
  "Cobrança semanal": "Weekly collection",
  "Clara · Toda segunda, às 9h": "Clara · Every Monday, 9 am",
  Ativa: "Active",
  "Resumo do dia": "Daily summary",
  "Lia · Dias úteis, às 18h": "Lia · Weekdays, 6 pm",
  "Posts da semana": "Weekly posts",
  "Davi · Toda sexta, às 10h": "Davi · Every Friday, 10 am",
  "Funil parado": "Stalled funnel",
  "Bruno · Dias úteis, às 9h": "Bruno · Weekdays, 9 am",
  Pausada: "Paused",
  Habilidades: "Skills",
  "Instruções passo a passo que você escreveu ou que os agentes aprenderam.":
    "Step-by-step instructions you wrote or the agents learned.",
  "Cobrança gentil": "Gentle collection",
  "Como lembrar um cliente sem constranger":
    "How to remind a customer without embarrassing them",
  "Clara, Lia": "Clara, Lia",
  "Fechamento do mês": "Month-end close",
  "Vendas, metas e resumo no Notion": "Sales, targets and a summary in Notion",
  "Trocas e devoluções": "Exchanges and returns",
  "Quando aceitar e quando chamar alguém":
    "When to accept and when to call someone",
  Conhecimento: "Knowledge",
  "O que os agentes sabem da sua empresa: memórias e documentos.":
    "What the agents know about your company: memories and documents.",
  "A Padaria Silva prefere ser cobrada pelo WhatsApp":
    "Padaria Silva prefers to be billed on WhatsApp",
  "Memória · aprendida pela Clara": "Memory · learned by Clara",
  "Política de trocas.pdf": "Exchange policy.pdf",
  "Documento · usado pela Ana": "Document · used by Ana",
  "Tabela de preços 2026.xlsx": "Price table 2026.xlsx",
  "Documento · usado pelo Bruno": "Document · used by Bruno",
  Conexões: "Connections",
  "Os apps que os agentes usam. 181 no catálogo.":
    "The apps the agents use. 181 in the catalogue.",
  "Planilhas Google": "Google Sheets",
  Documentos: "Documents",
  "✓ Conectado": "✓ Connected",
  "E-mail e agenda": "Email and calendar",
  "Vendas e CRM": "Sales and CRM",
  Conectar: "Connect",
  Configurações: "Settings",
  "A sua conta de IA e as preferências do app.":
    "Your AI account and the app's preferences.",
  "Conta de IA · assinatura": "AI account · subscription",
  Padrão: "Default",
  Aparência: "Appearance",
  "Tema escuro": "Dark theme",
  Aprovações: "Approvals",
  "Mensagens e pagamentos sempre pedem o seu sim":
    "Messages and payments always ask for your yes",

  // board
  Tarefas: "Tasks",
  "Acompanhe o trabalho dos seus agentes.": "Follow your agents' work.",
  "Estado das tarefas": "Task status",
  Backlog: "Backlog",
  "Em andamento": "In progress",
  "Precisa de você": "Needs you",
  "Não terminou": "Didn't finish",
  "Revisar o fluxo de cobrança": "Review the collection flow",
  Alta: "High",
  "Planejar posts de novembro": "Plan November posts",
  Média: "Medium",
  "Preparar cobranças da semana": "Prepare this week's collections",
  "Conferindo os pagamentos": "Checking the payments",
  "Criar posts da semana": "Create this week's posts",
  "Montando as artes": "Building the designs",
  "Atualizar oportunidades no CRM": "Update opportunities in the CRM",
  "Aguardando sua aprovação": "Waiting for your approval",
  "Responder aos clientes": "Reply to customers",
  "Concluído hoje": "Done today",
  "Conferir relatório de vendas": "Check the sales report",
  "Faltam dados do CRM": "CRM data is missing",
};
