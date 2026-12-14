/**
 * Português do Brasil para a janela de preparação e a de encerramento do Turno.
 *
 * A chave é o texto em inglês como o código o escreve (a mesma convenção do app), com os espaços
 * reduzidos a um. A janela não tem i18n próprio: `i18n.ts` troca o texto na tela por estas frases.
 *
 * Nenhuma frase daqui diz "CopilotKit" nem "OpenBot": um teste confere.
 */
export const EXACT: ReadonlyArray<readonly [string, string]> = [
  ["Stopping Turno.", "Parando o Turno."],
  ["Reconnecting…", "Reconectando…"],
  ["Reconnecting to Turno…", "Reconectando ao Turno…"],
  ["Try now", "Tentar agora"],
  ["View details", "Ver detalhes"],
  ["Couldn't open Turno", "Não deu para abrir o Turno"],
  ["The server didn't respond.", "O servidor não respondeu."],
  [
    "The computer running Turno didn't respond. Check that it's on and connected to the internet.",
    "O computador que roda o Turno não respondeu. Confira se ele está ligado e conectado à internet.",
  ],
  ["Waiting for server response.", "Aguardando resposta do servidor."],
  [
    "First time on this computer: this takes a few minutes.",
    "Primeira vez neste computador: leva alguns minutos.",
  ],
  ["Downloading agent components", "Baixando as peças dos agentes"],
  ["Saving your preferences", "Salvando suas preferências"],
  ["Starting services", "Ligando os serviços"],
  ["Downloading the new version", "Baixando a versão nova"],
  ["Switching versions", "Trocando a versão"],
  ["Starting Turno…", "Ligando o Turno…"],
  [
    "Starting services · a few seconds",
    "Ligando os serviços · alguns segundos",
  ],
  ["Installation stopped", "A instalação parou"],
  /*
   * WHERE THE SETUP STOPPED, AND THE SECOND TIME (#445). A failure that names its step, and a repeat
   * of the same one, which is where trying again stops being the useful advice.
   */
  ["Stopped at", "Parou em"],
  ["That didn't finish", "Isso não terminou"],
  ["Back", "Voltar"],
  [
    "Send these logs to the Turno team. Turno hides anything shaped like a key, a token or an email address; read them before you send.",
    "Envie estes registros para a equipe do Turno. O Turno esconde o que tem cara de chave, token ou e-mail; leia antes de enviar.",
  ],
  ["Language", "Idioma"],
  [
    "It stopped at the same step again. Copy the logs and send them to the Turno team.",
    "Parou na mesma etapa de novo. Copie os registros e envie para a equipe do Turno.",
  ],
  ["Try again", "Tentar de novo"],
  [
    "This stopped at the same step before. Trying it again is unlikely to fix it on its own — the logs below are what someone needs to see.",
    "Isso parou na mesma etapa antes. Tentar de novo dificilmente resolve sozinho — os registros abaixo são o que alguém precisa ver.",
  ],
  /* O primeiro uso no Windows, inteiro nos dois idiomas (#445). */
  ["Checking the required software", "Verificando o software necessário"],
  ["Preparing the installation", "Preparando a instalação"],
  ["Downloading Turno", "Baixando o Turno"],
  ["Downloading the images", "Baixando as imagens"],
  ["Saving the settings", "Salvando as configurações"],
  ["Starting the services", "Iniciando os serviços"],
  [
    "Checking whether this computer has everything Turno needs.",
    "Estou conferindo se este computador tem tudo o que o Turno precisa.",
  ],
  [
    "Getting the installation ready to change.",
    "Deixando a instalação pronta para mudar.",
  ],
  [
    "Turno is already running in another installation. Close it before continuing.",
    "O Turno já está rodando em outra instalação. Feche-a antes de continuar.",
  ],
  ["Close Turno and try again", "Fechar o Turno e tentar de novo"],
  ["Close and try again", "Fechar e tentar de novo"],
  [
    "Fetching Turno. The first time takes a little longer.",
    "Estou buscando o Turno. Na primeira vez demora um pouco.",
  ],
  [
    "Bringing the parts your agents work with.",
    "Estou trazendo as peças que seus agentes usam para trabalhar.",
  ],
  [
    "Saving your preferences on this computer.",
    "Estou guardando suas preferências neste computador.",
  ],
  [
    "Waking your agents up. Almost there.",
    "Estou acordando seus agentes. Falta pouco.",
  ],
  ["a few seconds", "alguns segundos"],
  ["about 2 min", "cerca de 2 min"],
  ["about 30 s", "cerca de 30 s"],
  ["Turno is ready", "O Turno está pronto"],
  ["Preparing Turno for you", "Preparando o Turno para você"],
  ["Turno couldn't finish installing", "O Turno não terminou de instalar"],
  [
    "The installation stopped. See what happened and try again.",
    "A instalação parou. Veja o que aconteceu e tente de novo.",
  ],
  ["All set. Turno opens next.", "Tudo pronto. O Turno abre em seguida."],
  [
    "Installing Turno on this computer. The first time, this can take a few minutes.",
    "Estamos instalando o Turno neste computador. Na primeira vez, isso pode levar alguns minutos.",
  ],
  ["This can take a few minutes", "Pode levar alguns minutos"],
  ["Start Turno", "Iniciar o Turno"],
  ["Installation progress", "Progresso da instalação"],
  ["Installation steps", "Etapas da instalação"],
  ["Done", "Concluído"],
  ["You approve what matters", "Você aprova o que importa"],
  [
    "You decide what your agents do on their own.",
    "Você decide o que os agentes fazem sozinhos.",
  ],
  ["Routines on schedule", "Rotinas no horário"],
  [
    "Reports and reminders go out by themselves, every day.",
    "Relatórios e lembretes saem sozinhos, todo dia.",
  ],
  ["Tasks on one board", "Tarefas num só quadro"],
  [
    "See what each agent is doing and what waits for you.",
    "Veja o que cada agente está fazendo e o que espera por você.",
  ],
  ["Connected to what you use", "Conectado ao que você usa"],
  [
    "Slack, Gmail, Notion, WhatsApp and much more.",
    "Slack, Gmail, Notion, WhatsApp e muito mais.",
  ],
  [
    "Couldn't reach the internet. Check your connection and try again.",
    "Não foi possível conectar à internet. Confira sua conexão e tente novamente.",
  ],
  [
    "Turno needs to turn on Windows features. Windows will ask for administrator permission and may ask to restart.",
    "O Turno precisa ativar recursos do Windows. O sistema pedirá a permissão de administrador e poderá pedir para reiniciar.",
  ],
  [
    "Turno needs to update a setting on this computer.",
    "O Turno precisa atualizar uma configuração deste computador.",
  ],
  [
    "A Windows update is missing. Windows may ask for administrator permission and a restart.",
    "Falta uma atualização do Windows. O sistema pode pedir permissão de administrador e reinicialização.",
  ],
  [
    "Turno needs to turn on a Windows feature. Windows will ask for administrator permission and may ask to restart.",
    "O Turno precisa ativar um recurso do Windows. O sistema pedirá permissão de administrador e poderá pedir para reiniciar.",
  ],
  [
    "An administrator has to allow the setup when Windows asks.",
    "Uma pessoa administradora deve autorizar a preparação quando o Windows pedir.",
  ],
  [
    "Restart the computer, open the firmware settings (usually F2, F10 or Delete while starting), turn on Intel VT-x or AMD-V and save. Then open Turno again.",
    "Reinicie o computador, abra as configurações de firmware (geralmente F2, F10 ou Delete ao ligar), ative Intel VT-x ou AMD-V e salve. Depois abra o Turno novamente.",
  ],
  [
    "This Windows runs inside another virtual machine. Ask the host machine's administrator to turn on nested virtualization, then open Turno again.",
    "O Windows está dentro de outra máquina virtual. Peça ao administrador da máquina hospedeira para ativar a virtualização aninhada e abra o Turno novamente.",
  ],
  [
    "Save your work. Once Windows restarts and you are signed in, open Turno again if it does not open by itself.",
    "Salve seu trabalho. Depois de reiniciar e entrar na sua conta, abra o Turno novamente se ele não abrir sozinho.",
  ],
  [
    "Windows could not restart by itself. Restart it from the Start menu.",
    "Não foi possível reiniciar automaticamente. Reinicie pelo menu Iniciar.",
  ],
  [
    "The setup did not finish. Check the Windows permission and try again.",
    "Não foi possível concluir a preparação. Confira a permissão do Windows e tente novamente.",
  ],
  ["Set up Windows", "Preparar o Windows"],
  /* A janela de estado (#445): as mesmas palavras nos dois idiomas. */
  [
    "What Turno is running on this computer and how much memory it uses.",
    "O que o Turno está executando neste computador e quanta memória usa.",
  ],
  ["Turno status", "Status do Turno"],
  /* O rótulo partilhado por dois processos diz qual deles é (#445, ponto 7). */
  ["Turno service (server)", "Serviço do Turno (servidor)"],
  ["Turno service (worker)", "Serviço do Turno (tarefas)"],
  [
    "Turno uses the back end while it runs. Stopping it frees memory until you start it again here.",
    "O Turno usa o back end enquanto está em execução. Pará-lo libera memória até você iniciá-lo de novo aqui.",
  ],
  ["Reading Turno’s status…", "Lendo o status do Turno…"],
  [
    "Sign in to Turno before starting its machine, so the machine has a real administrator.",
    "Entre no Turno antes de iniciar a máquina dele, para que a máquina tenha um administrador de verdade.",
  ],
  ["Turno machine: running", "Máquina do Turno: ligada"],
  ["Turno machine: starting", "Máquina do Turno: iniciando"],
  ["Turno machine: stopped", "Máquina do Turno: desligada"],
  [
    "Turno’s machine is almost out of disk space. Free space on this Mac and try again.",
    "A máquina do Turno está quase sem espaço em disco. Libere espaço neste Mac e tente de novo.",
  ],
  ["Application", "Aplicativo"],
  ["Running", "Em execução"],
  ["Stopped", "Parado"],
  ["Starting", "Iniciando"],
  ["Ready", "Pronto"],
  ["Not working in full", "Não está funcionando por completo"],
  ["Container engine", "Motor de contêineres"],
  ["Restarting Turno…", "Reiniciando o Turno…"],
  ["Stopping Turno…", "Parando o Turno…"],
  ["Restarting the back end…", "Reiniciando o back end…"],
  ["Stopping the back end…", "Parando o back end…"],
  ["Starting the back end…", "Iniciando o back end…"],
  ["did not finish. Try again.", "não terminou. Tente de novo."],
  ["Restart", "Reiniciar"],
  ["Stop", "Parar"],
  ["Version", "Versão"],
  ["Installed at", "Instalado em"],
  ["On this computer", "Neste computador"],

  ["Copy diagnostics", "Copiar diagnóstico"],
  ["Copied", "Copiado"],
  [
    "Could not open the logs folder. It is under Logs, below.",
    "Não foi possível abrir a pasta de logs. Ela está em Logs, abaixo.",
  ],
  [
    "Turno could not read the status. Try Refresh.",
    "O Turno não conseguiu ler o status. Tente Atualizar.",
  ],
  ["Refresh", "Atualizar"],
  ["Open log folder", "Abrir pasta de logs"],
  ["Databases", "Bancos de dados"],
  ["Front end and Bots", "Servidor e agentes"],
  ["Background jobs", "Tarefas em segundo plano"],
  ["Database", "Banco de dados"],
  ["Database setup", "Preparação do banco de dados"],
  ["Bot computer manager", "Gerenciador dos computadores dos agentes"],
  ["Bot computer", "Computador dos agentes"],
  ["Bot computer identity", "Identidade dos computadores dos agentes"],
  ["Agent browser", "Navegador dos agentes"],
  ["Bot", "Agente"],
  ["Conversations and learning", "Conversas e aprendizado"],
  ["Update Windows setup", "Atualizar a preparação do Windows"],
  ["Finish setting up Windows", "Concluir a preparação do Windows"],
  ["We need an administrator", "Precisamos de um administrador"],
  [
    "Turn on virtualization on the host",
    "Ativar a virtualização na máquina hospedeira",
  ],
  ["Restart Windows to continue", "Reinicie o Windows para continuar"],
  [
    "This computer could not be checked",
    "Não foi possível verificar este computador",
  ],
  ["Checking this computer…", "Verificando este computador…"],
  ["Complete", "Concluído"],
  ["Failed", "Falhou"],
  [
    "Docker gives Turno less memory than recommended. It works, but it may be slow with several Bots: raise the memory limit in Docker Desktop › Settings › Resources.",
    "O Docker dá ao Turno menos memória do que o recomendado. Funciona, mas pode ficar lento com vários Bots: aumente o limite de memória em Docker Desktop › Configurações › Recursos.",
  ],
  ["Settings", "Configurações"],
  ["Ports", "Portas"],
  ["Dependencies", "Dependências"],
  ["Installation", "Instalação"],
  ["Database", "Banco de dados"],
  ["Copy", "Copiar"],
  ["Copied", "Copiado"],
  ["Waiting for you", "Esperando por você"],
  [
    "Finish signing in in your browser…",
    "Termine de entrar na sua conta no navegador…",
  ],
  ["Pausing Turno's services", "Pausando os serviços do Turno"],
  [
    "Updating where Turno keeps your data",
    "Atualizando onde o Turno guarda seus dados",
  ],
  [
    "Waiting for where Turno keeps your data",
    "Aguardando o local onde o Turno guarda seus dados",
  ],
  ["Updating your data", "Atualizando seus dados"],
  ["Starting Turno's services", "Iniciando os serviços do Turno"],
  [
    "Turno couldn't connect your apps. Check your connection, then choose Connect apps. If it keeps happening, ask an admin.",
    "O Turno não conseguiu conectar seus aplicativos. Confira sua conexão e escolha Conectar aplicativos. Se continuar assim, peça ajuda a quem administra.",
  ],
  ["Back end stop failed:", "Não foi possível parar o servidor:"],
  [
    "Turno stopped, but some of its services didn't. They may still be running.",
    "O Turno parou, mas alguns serviços dele não. Eles ainda podem estar em execução.",
  ],
  [
    "Could not open your browser. Try the link again or open",
    "Não foi possível abrir o navegador. Tente o link de novo ou abra",
  ],
  ["manually. (", "manualmente. ("],
  ["Checking the software Turno needs.", "Conferindo o que o Turno precisa."],
  [
    "Turno could not check Windows setup",
    "O Turno não conseguiu verificar a preparação do Windows",
  ],
  ["Getting Turno ready", "Preparando o Turno"],
  ["Checking your saved setup…", "Conferindo sua configuração salva…"],
  ["Installation complete", "Instalação concluída"],
  ["Installing Turno", "Instalando o Turno"],
  [
    "Turno’s local software is ready. Next, connect your AI.",
    "O software local do Turno está pronto. Agora, conecte sua IA.",
  ],
  ["Back", "Voltar"],
  ["Retry installation", "Tentar instalar de novo"],
  ["Install Turno", "Instalar o Turno"],
  [
    "Turno starts as soon as you connect your AI.",
    "O Turno começa assim que você conecta sua IA.",
  ],
  ["Update progress", "Progresso da atualização"],
  ["Updating Turno", "Atualizando o Turno"],
  ["Unpacking the update", "Descompactando a atualização"],
  ["Starting Turno", "Iniciando o Turno"],
  ["Turno is stopped", "O Turno está parado"],
  [
    "Turno is getting ready and opens by itself. This usually takes a minute or two.",
    "O Turno está se preparando e abre sozinho. Isso costuma levar um ou dois minutos.",
  ],
  [
    "Your installation and saved connections are ready to reopen.",
    "Sua instalação e as conexões salvas estão prontas para reabrir.",
  ],
  ["Change AI connection", "Trocar a conexão com a IA"],
  ["Repair installation", "Reparar a instalação"],
  ["Installation options", "Opções da instalação"],
  ["Change installation", "Trocar a instalação"],
  ["Finishing setup", "Finalizando a preparação"],
  [
    "Turno is setting up on this computer and starts by itself when it’s ready. This can take a few minutes.",
    "O Turno está sendo preparado neste computador e inicia sozinho quando terminar. Isso pode levar alguns minutos.",
  ],
  ["Turno stopped", "O Turno parou"],
  ["Turno is running", "O Turno está em execução"],
  [
    "Turno is open in this window. You can also show it or stop it from its icon in",
    "O Turno está aberto nesta janela. Você também pode mostrá-lo ou pará-lo pelo ícone na",
  ],
  ["the menu bar", "barra de menus"],
  ["the system tray", "bandeja do sistema"],
  ["Stopping Turno…", "Parando o Turno…"],
  ["Loading Turno…", "Carregando o Turno…"],
  ["Show Turno", "Mostrar o Turno"],
  ["Stop Turno", "Parar o Turno"],
  ["Background install", "Instalação em segundo plano"],
  [
    "The Turno update didn't finish downloading",
    "A atualização do Turno não terminou de baixar",
  ],
  ["The Turno update didn't finish", "A atualização do Turno não terminou"],
  [
    "This version of Turno can't run on this computer. Check for an update to Turno.",
    "Esta versão do Turno não funciona neste computador. Procure uma atualização do Turno.",
  ],
  [
    "Turno got an answer it couldn't read. Retry. If it happens again, copy the logs below.",
    "O Turno recebeu uma resposta que não conseguiu ler. Tente de novo. Se acontecer outra vez, copie os logs abaixo.",
  ],
  ["Turno couldn't start.", "O Turno não conseguiu iniciar."],
  [
    "Turno is still busy with another step. Wait a moment, then Retry.",
    "O Turno ainda está ocupado com outra etapa. Espere um instante e tente de novo.",
  ],
  [
    "Setup stopped partway through with an error. Retry. If it stops again, copy the logs below.",
    "A preparação parou no meio por causa de um erro. Tente de novo. Se parar outra vez, copie os logs abaixo.",
  ],
  [
    "Turno couldn't run part of its own software. Retry.",
    "O Turno não conseguiu executar uma parte do próprio software. Tente de novo.",
  ],
  [
    "Part of Turno stopped without saying why. Retry. If it stops again, copy the logs below.",
    "Uma parte do Turno parou sem dizer por quê. Tente de novo. Se parar outra vez, copie os logs abaixo.",
  ],
  ["Docker Desktop", "Docker Desktop"],
  [
    "Turno is nearly out of disk space.",
    "O Turno está quase sem espaço em disco.",
  ],
  ["Try again", "Tentar de novo"],
  [
    "The license agreement hasn't been accepted yet.",
    "O contrato de licença ainda não foi aceito.",
  ],
  [
    "The license agreement could not be shown.",
    "Não foi possível mostrar o contrato de licença.",
  ],
  [
    "The license agreement was declined.",
    "O contrato de licença foi recusado.",
  ],
  [
    "Turno can't run on this computer as it's set up.",
    "O Turno não consegue funcionar neste computador do jeito que ele está configurado.",
  ],
  [
    "The software Turno runs on isn't running. Retry to start it.",
    "O software em que o Turno funciona não está em execução. Tente de novo para iniciá-lo.",
  ],
  [
    "Another app is using a network port Turno needs. Quit that app, then Retry.",
    "Outro aplicativo está usando uma porta de rede de que o Turno precisa. Feche esse aplicativo e tente de novo.",
  ],
  [
    "Setup stopped to ask something Turno can't answer. Copy the logs below and ask for help.",
    "A preparação parou para perguntar algo que o Turno não sabe responder. Copie os logs abaixo e peça ajuda.",
  ],
  [
    "Turno isn't answering yet. Wait a moment, then Retry.",
    "O Turno ainda não está respondendo. Espere um instante e tente de novo.",
  ],
  ["Your browser did not open.", "O navegador não abriu."],
  ["The evaluation licence has expired.", "A licença de avaliação expirou."],
  [
    "Turno has no evaluation licence on this computer.",
    "Este computador não tem licença de avaliação do Turno.",
  ],
  [
    "The evaluation licence is not valid.",
    "A licença de avaliação não é válida.",
  ],
  [
    "The licence belongs to a different organization.",
    "A licença pertence a outra organização.",
  ],
  [
    "This version of Turno can't finish setting up on this computer. Check for an update to Turno.",
    "Esta versão do Turno não consegue terminar a preparação neste computador. Procure uma atualização do Turno.",
  ],
  [
    "Part of Turno didn't pass its download check. Repair the installation to download it again.",
    "Uma parte do Turno não passou na verificação do download. Repare a instalação para baixá-la de novo.",
  ],
  [
    "Stopped at your request before it finished.",
    "Interrompido a seu pedido antes de terminar.",
  ],
  [
    "Turno took too long to set up, so it stopped waiting. What it already downloaded is kept, so Retry picks up from there.",
    "O Turno demorou demais para ficar pronto e parou de esperar. O que já foi baixado fica guardado, então ao tentar de novo ele continua de onde parou.",
  ],
  [
    "The evaluation agreement could not be accepted.",
    "Não foi possível aceitar o contrato de avaliação.",
  ],
  [
    "Turno can't run on your Podman machine as it's set up. Stop your Podman machine, run podman machine set --rootful, start it again, then Retry.",
    "O Turno não consegue funcionar no seu Podman do jeito que ele está configurado. Pare a máquina do Podman, execute podman machine set --rootful, inicie-a de novo e tente outra vez.",
  ],
  [
    "The download stopped. Retry continues where it left off.",
    "O download parou. Tentar de novo continua de onde parou.",
  ],
  ["Turno hasn't been checked yet.", "O Turno ainda não foi verificado."],
  [
    "Turno is ready. Its evaluation licence expires within 5 days.",
    "O Turno está pronto. A licença de avaliação expira em até 5 dias.",
  ],
  ["Turno is ready.", "O Turno está pronto."],
  ["Turno is starting.", "O Turno está iniciando."],
  ["Waiting for Base.", "Aguardando a Base."],
  ["Turno's services are stopped.", "Os serviços do Turno estão parados."],
  [
    "Turno's connection to its services on this computer is missing. Start Turno to set it up again.",
    "Falta a conexão do Turno com os serviços dele neste computador. Abra o Turno para configurar de novo.",
  ],
  [
    "Turno didn't answer in time. Start it again.",
    "O Turno não respondeu a tempo. Inicie de novo.",
  ],
  [
    "Turno started, and hasn't said yet whether it's ready.",
    "O Turno iniciou e ainda não disse se está pronto.",
  ],
  [
    "The software Turno runs on is running.",
    "O software em que o Turno funciona está em execução.",
  ],
  [
    "The software Turno runs on isn't running.",
    "O software em que o Turno funciona não está em execução.",
  ],
  [
    "The software Turno runs on hasn't been checked yet.",
    "O software em que o Turno funciona ainda não foi verificado.",
  ],
  [
    "Turno is connected to its services.",
    "O Turno está conectado aos serviços dele.",
  ],
  [
    "Turno isn't connected to its services. Restart Turno.",
    "O Turno não está conectado aos serviços dele. Reinicie o Turno.",
  ],
  [
    "Turno's connection has not been checked.",
    "A conexão do Turno ainda não foi verificada.",
  ],
  ["The AI provider key is valid.", "A chave do provedor de IA é válida."],
  ["The AI provider rejected the key.", "O provedor de IA recusou a chave."],
  [
    "The AI provider key has not been checked.",
    "A chave do provedor de IA ainda não foi verificada.",
  ],
  [
    "This installs Turno on this computer: the app, its database, your Bots, and the computers they work on. The first install takes about 10 minutes, so you might want to grab a coffee or tea.",
    "Isto instala o Turno neste computador: o aplicativo, o banco de dados, seus agentes e os computadores em que eles trabalham. A primeira instalação leva cerca de 10 minutos, então vale aproveitar para tomar um café.",
  ],
  ["Setup progress", "Progresso da instalação"],
  ["Preparing this computer", "Preparando este computador"],
  ["Downloading Turno", "Baixando o Turno"],
  ["Unpacking Turno", "Descompactando o Turno"],
  ["Waiting for you", "Esperando por você"],
  ["In progress", "Em andamento"],
  ["elapsed", "decorridos"],
  ["Download progress", "Progresso do download"],
  ["Total size not known yet", "Tamanho total ainda desconhecido"],
  ["Less than a minute left.", "Falta menos de um minuto."],
  ["About a minute left.", "Falta cerca de um minuto."],
  ["Installing Turno in the background", "Instalando o Turno em segundo plano"],
  ["Waiting for your password.", "Esperando sua senha."],
  [
    "Preparing this computer to run Turno.",
    "Preparando este computador para executar o Turno.",
  ],
  ["Downloading Turno.", "Baixando o Turno."],
  ["Downloading the rest of Turno.", "Baixando o restante do Turno."],
  [
    "Setting up Turno on this computer. This takes a few minutes the first time.",
    "Preparando o Turno neste computador. Na primeira vez, leva alguns minutos.",
  ],
  ["Downloading an update.", "Baixando uma atualização."],
  [
    "Getting Turno ready to start. This can take a few minutes.",
    "Deixando o Turno pronto para iniciar. Isso pode levar alguns minutos.",
  ],
  ["Turno is installed", "O Turno está instalado"],
  ["Turno's base (Docker or Podman)", "Base do Turno (Docker ou Podman)"],
  [
    "Starting the software Turno runs on",
    "Iniciando o software em que o Turno funciona",
  ],
  [
    "Checking the software Turno runs on",
    "Conferindo o software em que o Turno funciona",
  ],
  ["Turno update", "Atualização do Turno"],
  ["Update software", "Atualizar o software"],
  ["Local software", "Software local"],
  ["Turno's services", "Serviços do Turno"],
  ["Finishing the Turno update", "Finalizando a atualização do Turno"],
  ["Stopping Turno", "Parando o Turno"],
  ["Stopping Turno's services", "Parando os serviços do Turno"],
  [
    "Stopping the software Turno runs on",
    "Parando o software sobre o qual o Turno roda",
  ],
  ["Checking this computer", "Conferindo este computador"],
  [
    "Preparing a place on this computer for Turno",
    "Preparando um lugar neste computador para o Turno",
  ],
  ["Downloading what Turno needs", "Baixando o que o Turno precisa"],
  [
    "Preparing where Turno keeps your data",
    "Preparando onde o Turno guarda seus dados",
  ],
  ["Setting up your data", "Preparando seus dados"],
  ["Getting the update ready", "Preparando a atualização"],
  ["Checking Turno's settings", "Conferindo as configurações do Turno"],
  ["Starting Turno's apps", "Iniciando os aplicativos do Turno"],
  ["Checking your data", "Conferindo seus dados"],
  ["Waiting for Turno to respond", "Aguardando o Turno responder"],
  ["Connecting Turno to its services", "Conectando o Turno aos serviços dele"],
  [
    "Taking longer than usual, still working",
    "Está levando mais tempo que o normal, mas continua",
  ],
  ["Less than a minute left", "Falta menos de um minuto"],
  ["About a minute left", "Falta cerca de um minuto"],
  ["Setting up Turno", "Preparando o Turno"],
  [
    "A few minutes. It opens by itself.",
    "Leva alguns minutos. Ele abre sozinho.",
  ],
  ["See details", "Ver detalhes"],
  ["Downloading Turno…", "Baixando o Turno…"],
  ["Getting things ready…", "Preparando as coisas…"],
  ["What Turno does", "O que o Turno faz"],
  ["Assistant", "Assistente"],
  ["Research", "Pesquisa"],
  ["Writing", "Redação"],
  [
    "Assistant asked Research to look it up.",
    "O Assistente pediu à Pesquisa para procurar.",
  ],
  ["Daily summary", "Resumo do dia"],
  ["Monthly invoice", "Fatura do mês"],
  ["Weekly report", "Relatório semanal"],
  ["Send the report to the client?", "Enviar o relatório ao cliente?"],
  ["Approve", "Aprovar"],
  ["Reject", "Recusar"],
  ["New client", "Novo cliente"],
  ["Name", "Nome"],
  ["Email", "E-mail"],
  ["Save", "Salvar"],
  ["Agents that delegate", "Agentes que delegam"],
  [
    "One agent asks another for help, and the work carries on.",
    "Um agente pede ajuda ao outro, e o trabalho continua.",
  ],
  ["Routines that run alone", "Rotinas que rodam sozinhas"],
  [
    "At the time you chose, without you asking.",
    "No horário que você escolheu, sem você pedir.",
  ],
  ["Your apps, connected", "Os seus apps, conectados"],
  [
    "Gmail, Slack, Notion and the calendar your agents already use.",
    "Gmail, Slack, Notion e a agenda que seus agentes já usam.",
  ],
  ["Approval before acting", "Aprovação antes de agir"],
  [
    "You see what the agent will do, and decide.",
    "Você vê o que o agente vai fazer e decide.",
  ],
  ["It uses the browser", "Ele usa o navegador"],
  [
    "Opens the site, fills it in and brings the result back.",
    "Abre o site, preenche e traz o resultado.",
  ],
  ["Connecting Turno", "Conectando o Turno"],
  ["Opening Turno", "Abrindo o Turno"],
  [
    "Settings Turno saved were changed since, so it didn't connect. Retry, or repair the installation.",
    "As configurações que o Turno guardou mudaram desde então, então ele não conectou. Tente de novo ou repare a instalação.",
  ],
  [
    "Updating Turno. Your Bots and data stay as they are.",
    "Atualizando o Turno. Seus agentes e seus dados continuam como estão.",
  ],
  [
    "Updating Turno. Your Bots, sign-ins and data stay as they are.",
    "Atualizando o Turno. Seus agentes, seus logins e seus dados continuam como estão.",
  ],
  [
    "The update stopped downloading, so Turno runs the version it had. It picks up the download the next time it starts.",
    "A atualização parou de baixar, então o Turno continua na versão que tinha. Ele retoma o download na próxima vez que iniciar.",
  ],
  [
    "Turno didn't get ready in time. Retry to check again.",
    "O Turno não ficou pronto a tempo. Tente de novo para verificar outra vez.",
  ],
  ["Turno did not start.", "O Turno não iniciou."],
  ["Turno on this computer", "Turno neste computador"],
  ["Cancel", "Cancelar"],
  ["Retry", "Tentar de novo"],
  ["Start Turno", "Iniciar o Turno"],
  ["Turno download", "Download do Turno"],
  ["Downloading the rest of Turno", "Baixando o restante do Turno"],
  ["Setup needs you", "A preparação precisa de você"],
  ["Turno did not start", "O Turno não iniciou"],
  ["Setup stopped", "A preparação parou"],
  [
    "Everything else is ready. Retry starts Turno again.",
    "O resto já está pronto. Tentar de novo inicia o Turno outra vez.",
  ],
  [
    "Sign-in did not finish. Try again.",
    "O login não terminou. Tente de novo.",
  ],
  [
    "The license agreement could not be shown. Try again.",
    "Não foi possível mostrar o contrato de licença. Tente de novo.",
  ],
  ["Getting the license agreement…", "Buscando o contrato de licença…"],
  [
    "Turno couldn't record your acceptance. If a coding agent or a script opened Turno, quit it, open it yourself, and accept again.",
    "O Turno não conseguiu registrar o seu aceite. Se um agente de programação ou um script abriu o Turno, feche-o, abra você mesmo e aceite de novo.",
  ],
  ["Read the license agreement", "Ler o contrato de licença"],
  ["Accept", "Aceitar"],
  ["Turno", "Turno"],
  ["is available", "está disponível"],
  ["You are running", "Você está usando"],
  [
    ". Updating downloads the new version and restarts Turno.",
    ". Atualizar baixa a nova versão e reinicia o Turno.",
  ],
  // O cartão de atualização (#363): compacto, com as novidades abaixo.
  ["New version", "Nova versão"],
  ["Update", "Atualizar"],
  ["What's new", "O que há de novo"],
  ["Show what's new", "Ver novidades"],
  ["Hide what's new", "Ocultar novidades"],
  ["See all what's new", "Ver todas as novidades"],
  ["Downloading…", "Baixando…"],
  ["Restarting…", "Reiniciando…"],
  ["Update and restart", "Atualizar e reiniciar"],
  ["Update Turno", "Atualizar o Turno"],
  ["Updating Turno…", "Atualizando o Turno…"],
  [
    "The Turno on this computer needs a newer version of this app. Update Turno to keep going.",
    "O Turno neste computador precisa de uma versão mais nova deste aplicativo. Atualize o Turno para continuar.",
  ],
  ["Update now", "Atualizar agora"],
  ["Not now", "Agora não"],
  [
    "Turno could not install the update:",
    "O Turno não conseguiu instalar a atualização:",
  ],
  ["Your password is needed", "Sua senha é necessária"],
  ["Setup", "Preparação"],
  [
    "Check that the page shows this code:",
    "Confira se a página mostra este código:",
  ],
  ["Didn't open?", "Não abriu?"],
  ["Open the sign-in page", "Abrir a página de login"],
  ["Bot computer identity", "Identidade dos computadores dos agentes"],
  ["Front end and Bots", "Servidor e agentes"],
  ["Background jobs", "Tarefas em segundo plano"],
  ["Database setup", "Preparação do banco de dados"],
  ["Bot computer manager", "Gerenciador dos computadores dos agentes"],
  ["Bot computer", "Computador dos agentes"],
  ["Conversations and learning", "Conversas e aprendizado"],
  ["Setup helper", "Auxiliar de instalação"],
  ["Turno service", "Serviço do Turno"],
  ["Back-end service", "Serviço do servidor"],
  [
    "Turno needs Windows' permission to turn on a feature it needs. It asks again in a moment, or choose Try again.",
    "O Turno precisa da permissão do Windows para ativar um recurso de que depende. Ele pede de novo em instantes, ou escolha Tentar de novo.",
  ],
  [
    "Turno needs a Windows feature called Windows Subsystem for Linux (WSL 2) to run.",
    "O Turno precisa de um recurso do Windows chamado Subsistema do Windows para Linux (WSL 2) para funcionar.",
  ],
  [
    "Turn on Windows Subsystem for Linux",
    "Ativar o Subsistema do Windows para Linux",
  ],
  [
    "Windows will ask for your permission so Turno can turn it on. Then Windows needs one restart.",
    "O Windows vai pedir sua permissão para o Turno ativá-lo. Depois, o Windows precisa reiniciar uma vez.",
  ],
  [
    "Switch Windows Subsystem for Linux to version 2",
    "Mudar o Subsistema do Windows para Linux para a versão 2",
  ],
  [
    "WSL is installed but set to version 1. Turno needs version 2.",
    "O WSL está instalado, mas na versão 1. O Turno precisa da versão 2.",
  ],
  [
    "Turno switches it now. This takes a few seconds.",
    "O Turno muda isso agora. Leva alguns segundos.",
  ],
  [
    "Finish installing Windows Subsystem for Linux",
    "Terminar de instalar o Subsistema do Windows para Linux",
  ],
  [
    "WSL is turned on, but part of it is missing, so Turno can't run yet.",
    "O WSL está ativado, mas falta uma parte dele, então o Turno ainda não consegue funcionar.",
  ],
  [
    "Windows will ask for your permission so Turno can finish setting it up. Then Windows needs one restart.",
    "O Windows vai pedir sua permissão para o Turno terminar de prepará-lo. Depois, o Windows precisa reiniciar uma vez.",
  ],
  [
    "Turn on Virtual Machine Platform",
    "Ativar a Plataforma de Máquina Virtual",
  ],
  [
    "WSL 2 needs this Windows feature, and it is turned off.",
    "O WSL 2 precisa deste recurso do Windows, e ele está desativado.",
  ],
  [
    "An administrator needs to turn on WSL",
    "Uma pessoa administradora precisa ativar o WSL",
  ],
  [
    "Windows will ask for an administrator's name and password so Turno can turn it on. Then Windows needs one restart.",
    "O Windows vai pedir o nome e a senha de uma pessoa administradora para o Turno ativá-lo. Depois, o Windows precisa reiniciar uma vez.",
  ],
  ["Turn on virtualization", "Ativar a virtualização"],
  [
    "WSL 2 runs a small virtual machine, and virtualization is turned off in this computer's firmware. Turno cannot change that setting.",
    "O WSL 2 usa uma pequena máquina virtual, e a virtualização está desativada no firmware deste computador. O Turno não consegue mudar essa configuração.",
  ],
  ["Turn on nested virtualization", "Ativar a virtualização aninhada"],
  [
    "This Windows runs in a virtual machine, and its host does not pass virtualization through to it. WSL 2 needs it to run, and nothing inside this virtual machine can turn it on.",
    "Este Windows roda dentro de uma máquina virtual, e a máquina hospedeira não repassa a virtualização para ele. O WSL 2 precisa dela, e nada dentro desta máquina virtual consegue ativá-la.",
  ],
  [
    "Ask an administrator to open PowerShell as an administrator:",
    "Peça a uma pessoa administradora para abrir o PowerShell como administrador:",
  ],
  [
    "Open PowerShell as an administrator:",
    "Abra o PowerShell como administrador:",
  ],
  [
    "right-click the Start button and choose",
    "clique com o botão direito no botão Iniciar e escolha",
  ],
  ["Terminal (Admin)", "Terminal (Administrador)"],
  [
    "Have them paste these commands and press Enter:",
    "Peça para ela colar estes comandos e apertar Enter:",
  ],
  [
    "Paste these commands and press Enter:",
    "Cole estes comandos e aperte Enter:",
  ],
  [
    "Restart Windows, then open Turno again",
    "Reinicie o Windows e abra o Turno de novo",
  ],
  ["Shut down this virtual machine.", "Desligue esta máquina virtual."],
  [
    "In the virtual machine app on the host, turn on nested virtualization for it. In Hyper-V, run",
    "No aplicativo de máquinas virtuais da máquina hospedeira, ative a virtualização aninhada para ela. No Hyper-V, execute",
  ],
  ["; in VMware,", "; no VMware,"],
  ["Enable hypervisor applications", "Ativar aplicativos de hipervisor"],
  ["; in Parallels,", "; no Parallels,"],
  ["Enable nested virtualization", "Ativar a virtualização aninhada"],
  [
    ". In the cloud, choose a size that supports it.",
    ". Na nuvem, escolha um tamanho que ofereça isso.",
  ],
  [
    "Start the virtual machine, then open Turno again.",
    "Inicie a máquina virtual e abra o Turno de novo.",
  ],
  [
    "Restart and open the firmware settings (UEFI or BIOS). The key is usually F2, F10, F12 or Delete while the computer starts.",
    "Reinicie e abra as configurações do firmware (UEFI ou BIOS). A tecla costuma ser F2, F10, F12 ou Delete enquanto o computador liga.",
  ],
  ["Turn on", "Ative"],
  ["Intel VT-x", "Intel VT-x"],
  [
    "(Intel Virtualization Technology) or",
    "(Intel Virtualization Technology) ou",
  ],
  ["AMD-V", "AMD-V"],
  [
    "(SVM Mode), then save and restart.",
    "(modo SVM), depois salve e reinicie.",
  ],
  ["Start Turno again.", "Inicie o Turno de novo."],
  ["Before Turno can start", "Antes de o Turno iniciar"],
  [
    "Setting up Windows. Approve the Windows prompt when it asks. This can take a few minutes.",
    "Preparando o Windows. Aprove a janela do Windows quando ela aparecer. Isso pode levar alguns minutos.",
  ],
  ["Getting ready to set up Windows…", "Começando a preparar o Windows…"],
  ["Or run the commands yourself", "Ou execute os comandos você mesmo"],
  [
    "Windows on a Mac with Apple silicon cannot do this in any virtual machine app. Use a Windows PC, or an x64 cloud virtual machine whose size supports nested virtualization.",
    "O Windows em um Mac com chip Apple não consegue fazer isso em nenhum aplicativo de máquina virtual. Use um PC com Windows ou uma máquina virtual x64 na nuvem, com um tamanho que ofereça virtualização aninhada.",
  ],
  [
    "In a virtual machine, turn on nested virtualization for it in the host's settings instead.",
    "Em uma máquina virtual, ative a virtualização aninhada nas configurações da máquina hospedeira.",
  ],
  ["Restart Windows to finish", "Reinicie o Windows para terminar"],
  [
    "Windows Subsystem for Linux is set up. Windows needs to restart before Turno can use it. Turno opens again after you sign back in.",
    "O Subsistema do Windows para Linux está preparado. O Windows precisa reiniciar antes de o Turno poder usá-lo. O Turno abre de novo quando você entrar na sua conta.",
  ],
  ["Restarting Windows…", "Reiniciando o Windows…"],
  ["Restart now", "Reiniciar agora"],
  [
    "Save your work in other apps first. To restart later, use the Start menu, then open Turno.",
    "Salve seu trabalho nos outros aplicativos primeiro. Para reiniciar depois, use o menu Iniciar e abra o Turno.",
  ],
  ["Sign-in didn’t finish. Try again.", "O login não terminou. Tente de novo."],
  [
    "Turno can't run with the app this computer uses to run its software. It works with Docker Desktop or Podman.",
    "O Turno não funciona com o aplicativo que este computador usa para executar o software dele. Ele funciona com o Docker Desktop ou o Podman.",
  ],
  [
    "The license agreement isn’t available right now. Try again later.",
    "O contrato de licença não está disponível agora. Tente de novo mais tarde.",
  ],
  ["Accept the license agreement", "Aceite o contrato de licença"],
  ["Setting up your apps", "Preparando seus aplicativos"],
  ["Connect your apps", "Conecte seus aplicativos"],
  [
    "Switch to Docker Desktop or Podman",
    "Mude para o Docker Desktop ou o Podman",
  ],
  ["Change this computer's setup", "Mude a configuração deste computador"],
  ["Setting up this computer", "Preparando este computador"],
  [
    "Open Docker Desktop. To use Podman instead, quit the app you use now and start Podman.",
    "Abra o Docker Desktop. Para usar o Podman em vez dele, feche o aplicativo que você usa agora e inicie o Podman.",
  ],
  [
    "If Docker still uses the other app, run this in a terminal to switch it to Docker Desktop:",
    "Se o Docker continuar usando o outro aplicativo, execute isto em um terminal para voltar ao Docker Desktop:",
  ],
  ["Choose Try again.", "Escolha Tentar de novo."],
  [
    "Make the change, then choose Try again.",
    "Faça a mudança e escolha Tentar de novo.",
  ],
  ["Preparing this computer…", "Preparando este computador…"],
  ["Connecting your apps…", "Conectando seus aplicativos…"],
  [
    "You can continue without them. Turno tries again each time it starts.",
    "Você pode continuar sem eles. O Turno tenta de novo toda vez que inicia.",
  ],
  ["Connect apps", "Conectar aplicativos"],
  ["Continue", "Continuar"],
  [
    "Finishing the update so nothing is left half done",
    "Terminando a atualização para não deixar nada pela metade",
  ],
  ["Closing Turno's apps", "Fechando os aplicativos do Turno"],
  ["Closing Turno's services", "Fechando os serviços do Turno"],
  ["Closing Turno", "Fechando o Turno"],
  ["How far along", "Andamento"],
  ["so far", "até agora"],
  ["Shutting down Turno", "Encerrando o Turno"],
  [
    "Part of it could not be stopped. Turno says what happened the next time it opens.",
    "Uma parte não pôde ser parada. O Turno conta o que aconteceu na próxima vez que abrir.",
  ],
  [
    "Turno is stopping what it started on this computer, then it closes.",
    "O Turno está parando o que iniciou neste computador e, depois, fecha.",
  ],
  ["Shutdown progress", "Progresso do encerramento"],
  ["Sign in to open your workspace.", "Entre para abrir o seu workspace."],
  ["Continue with Google", "Continuar com Google"],
  ["Continue with Microsoft", "Continuar com Microsoft"],
  ["Opening Google…", "Abrindo o Google…"],
  ["Opening Microsoft…", "Abrindo a Microsoft…"],
  ["Opening the sign-in…", "Abrindo o login…"],
  ["or", "ou"],
  ["Sign in with email", "Entrar com e-mail"],
  [
    "The download was interrupted. Check the internet connection and try again.",
    "O download foi interrompido. Verifique a conexão com a internet e tente de novo.",
  ],
  [
    "Could not open the Google sign-in. Try again or sign in with email.",
    "Não foi possível abrir o login do Google. Tente de novo ou entre com e-mail.",
  ],
  [
    "Finish in your browser. This window goes on by itself.",
    "Termine no navegador. Esta janela continua sozinha.",
  ],
  ["Interrupted", "Interrompido"],
  [
    "A team of agents that works with you.",
    "Uma equipe de agentes que trabalha com você.",
  ],
  [
    "Delegate, approve and follow everything in one place.",
    "Delegue, aprove e acompanhe tudo num só lugar.",
  ],
  ["Agents that delegate", "Agentes que delegam"],
  [
    "One agent asks another for help, and the work goes on.",
    "Um agente pede ajuda ao outro, e o trabalho continua.",
  ],
  ["You're in charge", "Você no comando"],
  [
    "You decide what agents do on their own. Routines run on schedule.",
    "Você decide o que os agentes fazem sozinhos. As rotinas rodam no horário.",
  ],
  [
    "Gmail, Calendar, Slack and WhatsApp work with your agents.",
    "Gmail, Agenda, Slack e WhatsApp trabalham com os seus agentes.",
  ],
  // Pieces of the interface drawn on the brand half: illustration, not the person's data.
  ["Prepare Friday’s launch.", "Prepara o lançamento de sexta."],
  [
    "I asked Lia for the email and Davi for the contact list. I’ll tell you when it’s ready.",
    "Pedi à Lia o e-mail e ao Davi a lista de contatos. Aviso quando estiver pronto.",
  ],
  ["wants to send an email", "quer enviar um e-mail"],
  ["To", "Para"],
  ["248 contacts", "248 contatos"],
  ["Subject", "Assunto"],
  ["Friday launch", "Lançamento de sexta"],
  ["Preview", "Prévia"],
  [
    "“The autumn harvest is here. Reserve your box by Thursday…”",
    "“Chegou a safra de outono. Reserve a sua caixa até quinta…”",
  ],
  ["Decline", "Recusar"],
  ["Sales report", "Relatório de vendas"],
  ["Mon 8:00", "seg 08:00"],
  ["Cash reconciliation", "Conciliação do caixa"],
  ["Every day 6:00 PM", "todo dia 18:00"],
  ["Google Calendar", "Google Agenda"],
  ["Welcome to Turno", "Bem-vindo ao Turno"],
  [
    "Sign in with your Turno account to open your workspace.",
    "Entre com a sua conta Turno para abrir o seu workspace.",
  ],
  ["Create account", "Criar conta"],
  ["Use your own server", "Usar um servidor próprio"],
  [
    "Use only this computer, without an account",
    "Usar só neste computador, sem conta",
  ],
  ["Set up Turno", "Preparar o Turno"],
  ["Install", "Instalar"],
  ["Choose where Turno runs.", "Escolha onde o Turno vai rodar."],
  ["Where Turno runs", "Onde o Turno roda"],
  ["Turno address", "Endereço do Turno"],
  [
    "Use another one only if your company runs its own Turno.",
    "Use outro só se a sua empresa tiver um Turno próprio.",
  ],
  ["Opening the sign-in in your browser…", "Abrindo o login no seu navegador…"],
  [
    "Finish signing in in your browser. Turno opens here when you come back.",
    "Termine de entrar no seu navegador. O Turno abre aqui quando você voltar.",
  ],
  ["Sign in again", "Entrar de novo"],
  ["Open in browser", "Abrir no navegador"],
  ["Checking the address…", "Verificando o endereço…"],
  ["Use Turno on this computer instead", "Usar o Turno neste computador"],
  ["Opening Turno…", "Abrindo o Turno…"],
  [
    "That address isn't a Turno we can connect to. Check it and try again.",
    "Não foi possível conectar a esse endereço. Confira e tente de novo.",
  ],
  ["Updates", "Atualizações"],
  [
    "Turno updates itself with signed updates from its publisher. The next Start after an update brings this installation to the same version and keeps your data.",
    "O Turno se atualiza sozinho, com atualizações assinadas por quem o publica. O próximo início depois de uma atualização leva esta instalação à mesma versão e mantém seus dados.",
  ],
  ["Check for updates", "Procurar atualizações"],
  ["is available. You are running", "está disponível. Você está usando"],
  ["is up to date.", "está atualizado."],
  ["Turno is downloading", "O Turno está baixando"],
  ["and restarts when it's done.", "e reinicia quando terminar."],
  ["Backing up your data.", "Fazendo uma cópia dos seus dados."],
  ["Downloading the update.", "Baixando a atualização."],
  ["Installing the update.", "Instalando a atualização."],
  ["Starting Turno.", "Iniciando o Turno."],
  ["Downloading the update", "Baixando a atualização"],
  ["Installing the update", "Instalando a atualização"],
  ["Starting the updated Turno", "Iniciando o Turno atualizado"],
  [
    "Finish installing Turno's local software before signing in or starting. Return to Install and try again.",
    "Termine de instalar o software local do Turno antes de entrar na conta ou iniciar. Volte para Instalar e tente de novo.",
  ],
  ["Get a Google Gemini API key", "Obter uma chave de API do Google Gemini"],
  ["Get an xAI API key", "Obter uma chave de API da xAI"],
  ["Get an Unbiased AI API key", "Obter uma chave de API da Unbiased AI"],
  [
    "Authorize Gemini API access using the configured Google Cloud project and its API quota.",
    "Autorize o acesso à API do Gemini usando o projeto do Google Cloud configurado e a cota dele.",
  ],
  [
    "Authorize Turno to use models available to your xAI account.",
    "Autorize o Turno a usar os modelos disponíveis na sua conta da xAI.",
  ],
  [
    "Sign in or create an Unbiased AI account in your browser and approve the code shown here. Turno receives an API key for Pareto and keeps it on this computer.",
    "Entre ou crie uma conta da Unbiased AI no navegador e aprove o código mostrado aqui. O Turno recebe uma chave de API para o Pareto e a guarda neste computador.",
  ],
  [
    "Turno could not stop the ChatGPT sign-in.",
    "O Turno não conseguiu interromper o login do ChatGPT.",
  ],
  [
    "Turno could not cancel the pending provider sign-in.",
    "O Turno não conseguiu cancelar o login do provedor que estava pendente.",
  ],
  ["Refresh your AI connection", "Atualizar a conexão com a IA"],
  ["Connect your AI", "Conecte sua IA"],
  [
    "Choose the AI your Bots use. Sign in with a plan you already have, or use an API key.",
    "Escolha a IA que seus agentes usam. Entre com um plano que você já tem ou use uma chave de API.",
  ],
  ["Model provider", "Provedor do modelo"],
  ["Choose a different provider", "Escolher outro provedor"],
  ["Change", "Trocar"],
  ["Sign in with my plan", "Entrar com o meu plano"],
  ["Sign in", "Entrar"],
  /* O portão da conta (#449). */
  ["Sign in to your Turno account", "Entre na sua conta Turno"],
  [
    "Use the email that received the invitation.",
    "Use o e-mail que recebeu o convite.",
  ],
  [
    "A team that works with you and for you.",
    "Uma equipe que trabalha com você e para você.",
  ],
  ["Ask for an invitation", "Pedir convite"],
  ["Cancel", "Cancelar"],
  [
    "Waiting for you to finish in the browser…",
    "Esperando você terminar no navegador…",
  ],
  ["No connection. Try again.", "Sem conexão. Tente de novo."],
  [
    "This account doesn't have access. Sign in with the email from your invitation.",
    "Esta conta não tem acesso. Entre com o e‑mail do convite.",
  ],
  ["Couldn't sign in. Try again.", "Não foi possível entrar. Tente de novo."],
  ["Use an API key", "Usar uma chave de API"],
  ["Signed in to", "Conectado a"],
  [
    "Waiting for you to approve sign-in in your browser.",
    "Esperando você aprovar o login no navegador.",
  ],
  ["Verification code:", "Código de verificação:"],
  ["Open sign-in page", "Abrir a página de login"],
  ["Cancel sign-in", "Cancelar o login"],
  ["with", "com"],
  ["Preparing sign-in…", "Preparando o login…"],
  ["Model name", "Nome do modelo"],
  ["Your plan will be used.", "Seu plano será usado."],
  ["Sign in again with", "Entrar de novo com"],
  ["Your Bot will use", "Seu agente vai usar o"],
  ["Claude Agent SDK", "Claude Agent SDK"],
  [
    ". It’s the one that can use this plan.",
    ". É o que consegue usar este plano.",
  ],
  [
    "Approve the request in your browser, then paste the code it shows you.",
    "Aprove o pedido no navegador e cole o código que ele mostrar.",
  ],
  ["Code from your browser", "Código do navegador"],
  ["Finish signing in", "Terminar o login"],
  ["Checking the code…", "Conferindo o código…"],
  ["Waiting for you to approve it…", "Esperando você aprovar…"],
  ["Use a saved", "Usar um login"],
  ["sign-in", "salvo"],
  ["A saved", "Uma chave de API"],
  ["API key will be used.", "salva será usada."],
  ["API key", "Chave de API"],
  [
    "A saved API key for this endpoint will be used.",
    "Será usada uma chave de API salva para este endereço.",
  ],
  ["Continue without the saved key", "Continuar sem a chave salva"],
  ["Base URL", "URL base"],
  ["https://…/v1", "https://…/v1"],
  [
    "Advanced compatible endpoint options",
    "Opções avançadas do endereço compatível",
  ],
  [
    "Container Base URL, if different",
    "URL base no contêiner, se for diferente",
  ],
  ["http://ollama:11434/v1", "http://ollama:11434/v1"],
  [
    "Leave this empty unless containers need a different address for a locally hosted model. Remote endpoints usually use the same Base URL.",
    "Deixe vazio, a menos que os contêineres precisem de um endereço diferente para um modelo hospedado neste computador. Endereços remotos costumam usar a mesma URL base.",
  ],
  [
    "the name the endpoint knows it by",
    "o nome pelo qual o endereço o conhece",
  ],
  ["API key, if the endpoint needs one", "Chave de API, se o endereço pedir"],
  ["What this means", "O que isso significa"],
  ["Get setup help", "Obter ajuda com a preparação"],
  [
    "Paste these logs into the AI assistant you use, such as Claude or ChatGPT, and ask what went wrong. Turno takes out keys, passwords and your email address first.",
    "Cole estes logs no assistente de IA que você usa, como Claude ou ChatGPT, e pergunte o que deu errado. O Turno tira chaves, senhas e seu e-mail antes.",
  ],
  ["Copy logs", "Copiar registros"],
  // Turno's machine, first opening (#653 M4, texts by Prisma, approved by the CEO 06/12).
  [
    "The first time, Turno gets its files ready on this computer. It takes less than a minute.",
    "Na primeira vez, o Turno prepara os arquivos dele neste computador. Leva menos de um minuto.",
  ],
  [
    "This only happens the first time. Turno opens by itself when it's ready.",
    "Isso só acontece na primeira vez. O Turno abre sozinho quando estiver pronto.",
  ],
  ["Checking the Turno files", "Conferindo os arquivos do Turno"],
  ["Preparing the disk for Turno", "Preparando o disco para o Turno"],
  [
    "There isn't enough space for the Turno files",
    "Não há espaço suficiente para os arquivos do Turno",
  ],
  ["not enough space", "falta espaço"],
  ["Open storage settings", "Abrir o armazenamento"],
  ["Gathering logs…", "Reunindo logs…"],
  ["Save to a file", "Salvar em um arquivo"],
  ["Saved in the log folder.", "Salvo na pasta de logs."],
  [
    "Couldn't copy the logs. Try Save to a file.",
    "Não foi possível copiar os logs. Tente Salvar em um arquivo.",
  ],
  [
    "Couldn't save the logs. Try Copy logs.",
    "Não foi possível salvar os logs. Tente Copiar logs.",
  ],
  ["That didn’t finish", "Isso não terminou"],
  ["Technical details", "Detalhes técnicos"],
  [
    "A previous Turno installation left data here",
    "Uma instalação anterior do Turno deixou dados aqui",
  ],
  [
    "I couldn't open the previous installation's data",
    "Não consegui abrir os dados da instalação anterior",
  ],
  [
    "Its encryption key isn't on this computer; Start fresh keeps the old database in a dated backup and opens a new Turno.",
    "A chave de criptografia dele não está neste computador; Começar do zero guarda o banco antigo em uma cópia com data e abre um Turno novo.",
  ],
  [
    "It is from an older Turno; Start fresh removes the leftover files and opens a new Turno.",
    "Ele é de um Turno anterior; Começar do zero remove os arquivos que sobraram e abre um Turno novo.",
  ],
  [
    "The old database is kept as a dated copy on this computer.",
    "O banco antigo é guardado como uma cópia com data neste computador.",
  ],
  [
    "If you still have the previous installation’s folder and its original encryption key, restore it and choose it under Installation options instead.",
    "Se você ainda tem a pasta da instalação anterior e a chave de criptografia original, restaure-a e escolha-a em Opções da instalação.",
  ],
  [
    "It includes its database of saved chats, agents and settings, and other files from the previous installation.",
    "Inclui o banco de conversas, agentes e configurações salvas, e outros arquivos da instalação anterior.",
  ],
  [
    "It includes its database of saved chats, agents and settings.",
    "Inclui o banco de conversas, agentes e configurações salvas.",
  ],
  [
    "It includes files from the previous installation.",
    "Inclui arquivos da instalação anterior.",
  ],
  [
    "A new installation does not reuse it. Start fresh keeps the old database in a dated backup, removes the other leftover files, and then starts Turno.",
    "Uma instalação nova não os reaproveita. Começar do zero guarda o banco antigo em uma cópia com data, remove os outros arquivos que sobraram e inicia o Turno.",
  ],
  [
    "A new installation does not reuse it. Start fresh keeps the old database in a dated backup, then starts Turno.",
    "Uma instalação nova não os reaproveita. Começar do zero guarda o banco antigo em uma cópia com data e inicia o Turno.",
  ],
  [
    "A new installation does not reuse it. Start fresh removes the leftover files, then starts Turno.",
    "Uma instalação nova não os reaproveita. Começar do zero remove os arquivos que sobraram e inicia o Turno.",
  ],
  ["Start fresh?", "Começar do zero?"],
  ["Starting fresh…", "Começando do zero…"],
  ["Start fresh", "Começar do zero"],
  [
    "Turno will keep the old database in a dated backup and remove the other leftover files. The new installation starts empty, so the old chats, agents and settings will not appear in it.",
    "O Turno vai guardar o banco antigo em uma cópia com data e remover os outros arquivos que sobraram. A instalação nova começa vazia, então as conversas, os agentes e as configurações antigas não vão aparecer nela.",
  ],
  [
    "Turno will keep the old database in a dated backup. The new installation starts empty, so the old chats, agents and settings will not appear in it.",
    "O Turno vai guardar o banco antigo em uma cópia com data. A instalação nova começa vazia, então as conversas, os agentes e as configurações antigas não vão aparecer nela.",
  ],
  [
    "Turno will remove the leftover files and start a new installation. The old chats, agents and settings will not appear in it.",
    "O Turno vai remover os arquivos que sobraram e iniciar uma instalação nova. As conversas, os agentes e as configurações antigas não vão aparecer nela.",
  ],
  [
    "The backup is named with the date. To use that data again instead, do not start. Restore the previous installation’s folder with its original encryption key and choose it under Installation options.",
    "A cópia leva a data no nome. Para usar esses dados de novo, não inicie. Restaure a pasta da instalação anterior com a chave de criptografia original e escolha-a em Opções da instalação.",
  ],
  [
    "To use that data again instead, do not start. Restore the previous installation’s folder with its original encryption key and choose it under Installation options.",
    "Para usar esses dados de novo, não inicie. Restaure a pasta da instalação anterior com a chave de criptografia original e escolha-a em Opções da instalação.",
  ],
  [
    "To keep that data instead, do not start. Restore the previous installation’s folder and choose it under Installation options.",
    "Para manter esses dados, não inicie. Restaure a pasta da instalação anterior e escolha-a em Opções da instalação.",
  ],
  [
    "To keep that data instead, restore the previous installation’s folder and choose it under Installation options.",
    "Para manter esses dados, restaure a pasta da instalação anterior e escolha-a em Opções da instalação.",
  ],
  ["What Start fresh keeps", "O que Começar do zero guarda"],
  ["What Start fresh removes", "O que Começar do zero remove"],
  [
    "It first removes these stopped parts of the previous installation, which still use that data:",
    "Antes, ele remove estas partes paradas da instalação anterior, que ainda usam esses dados:",
  ],
];

/**
 * As frases da entrada na conta da CopilotKit, ditas como são: a conta e o contrato não são do Turno.
 * REMOVER COM A CPK-OUT (#75): quando esse caminho sair do app, estas frases e as telas somem.
 */
export const REMOVE_WITH_CPK_OUT: ReadonlyArray<readonly [string, string]> = [
  ["Sign in to CopilotKit.", "Entre na sua conta da CopilotKit."],
  [
    "Turno needs your CopilotKit account to finish setting up.",
    "O Turno precisa da sua conta da CopilotKit para terminar a preparação.",
  ],
  ["Sign in to CopilotKit", "Entrar na conta da CopilotKit"],
  [
    "To run Turno on this computer, accept the CopilotKit license agreement.",
    "Para executar o Turno neste computador, aceite o contrato de licença da CopilotKit.",
  ],
  [
    "If your browser shows the CopilotKit dashboard after you choose an organization, open the sign-in page again.",
    "Se o navegador mostrar o painel da CopilotKit depois de você escolher uma organização, abra a página de login de novo.",
  ],
];

/**
 * Frases que o lado Rust (`src-tauri`) manda e a janela mostra como vieram. A chave é a frase em
 * inglês do Rust, com o nome antigo do produto onde ele ainda está lá.
 */
export const FROM_RUST: ReadonlyArray<readonly [string, string]> = [
  [
    "Turno {} needs launcherApi {needs}; this app is {own} and speaks launcherApi {speaks}",
    "O Turno {} precisa de launcherApi {needs}; este aplicativo é {own} e fala launcherApi {speaks}",
  ],
  // Turno's machine (#653 M4): the native rows' lines and refusals.
  ["Checking the Turno files.", "Conferindo os arquivos do Turno."],
  ["The Turno files are here.", "Os arquivos do Turno estão aqui."],
  ["Preparing the disk for Turno.", "Preparando o disco para o Turno."],
  ["The disk for Turno is ready.", "O disco do Turno está pronto."],
  [
    "Turno's files are not on this computer yet. Install them and try again.",
    "Os arquivos do Turno ainda não estão neste computador. Instale-os e tente de novo.",
  ],
  [
    "Some of Turno's files are missing on this computer. Install them again and try again.",
    "Faltam arquivos do Turno neste computador. Instale-os de novo e tente de novo.",
  ],
  [
    "The server in Turno's virtual machine is not compatible with this app. Update it before starting.",
    "O servidor na máquina virtual do Turno não é compatível com este aplicativo. Atualize-a antes de iniciar.",
  ],
  [
    "The server in Turno's virtual machine does not report API compatibility (apiCompat). Update the machine before starting.",
    "O servidor na máquina virtual do Turno não informa a compatibilidade de API (apiCompat). Atualize a máquina antes de iniciar.",
  ],
  [
    "Turno's virtual machine stopped four times and could not be recovered. Restart Turno.",
    "A máquina virtual do Turno parou quatro vezes e não pôde ser recuperada. Reinicie o Turno.",
  ],
  ["OpenBot is already installed.", "O Turno já está instalado neste Mac."],
  [
    "OpenBot found a database and other data from a previous installation, but its encryption key is unavailable. Restore the original key to keep its saved data, or choose Start fresh to keep the old database in a dated backup and start a new installation.",
    "O Turno encontrou um banco de dados e outros dados de uma instalação anterior, mas a chave de criptografia deles não está disponível. Restaure a chave original para manter os dados salvos ou escolha Começar do zero para guardar o banco antigo em uma cópia com data e iniciar uma instalação nova.",
  ],
  [
    "OpenBot found a database from a previous installation, but its encryption key is unavailable. Restore the original key to keep its saved data, or choose Start fresh to keep the old database in a dated backup and start a new installation.",
    "O Turno encontrou um banco de dados de uma instalação anterior, mas a chave de criptografia dele não está disponível. Restaure a chave original para manter os dados salvos ou escolha Começar do zero para guardar o banco antigo em uma cópia com data e iniciar uma instalação nova.",
  ],
  ["Turno is ready.", "O Turno está pronto."],
  ["Checking the software OpenBot needs.", "Conferindo o que o Turno precisa."],
  ["This computer is ready to run Turno.", "Este computador está pronto."],
  ["Turno is downloaded.", "Download concluído."],
  ["Saving your settings.", "Salvando suas configurações."],
  ["Your settings are saved.", "Configurações salvas."],
  ["Starting Turno's services.", "Ligando as conversas e os agentes."],
  ["Turno's services are running.", "As conversas e os agentes estão no ar."],
  ["Finishing the installation.", "Finalizando a instalação."],
  ["Turno is installed.", "Instalação concluída."],
  ["Waiting for Turno to respond.", "Aguardando o Turno responder."],
  ["Opening Turno.", "Abrindo o Turno."],
  ["Stopping Turno.", "Parando o Turno."],
  ["Reconnecting…", "Reconectando…"],
  ["Reconnecting to Turno…", "Reconectando ao Turno…"],
  ["Try now", "Tentar agora"],
  ["View details", "Ver detalhes"],
  ["Couldn't open Turno", "Não deu para abrir o Turno"],
  ["The server didn't respond.", "O servidor não respondeu."],
  [
    "The computer running Turno didn't respond. Check that it's on and connected to the internet.",
    "O computador que roda o Turno não respondeu. Confira se ele está ligado e conectado à internet.",
  ],
  ["Waiting for server response.", "Aguardando resposta do servidor."],
  [
    "First time on this computer: this takes a few minutes.",
    "Primeira vez neste computador: leva alguns minutos.",
  ],
  ["Downloading agent components", "Baixando as peças dos agentes"],
  ["Saving your preferences", "Salvando suas preferências"],
  ["Starting services", "Ligando os serviços"],
  ["Downloading the new version", "Baixando a versão nova"],
  ["Switching versions", "Trocando a versão"],
  ["Starting Turno…", "Ligando o Turno…"],
  [
    "Starting services · a few seconds",
    "Ligando os serviços · alguns segundos",
  ],
  ["Installation stopped", "A instalação parou"],
  ["Working on it.", "Trabalhando nisso."],
  ["Done.", "Concluído."],
  ["This part stopped. What happened is said below.", "Esta etapa parou."],
  [
    "could not find the latest Turno release: {error}. No release is published yet, or this computer cannot reach GitHub.",
    "não foi possível encontrar a versão mais recente do Turno: {error}. Ainda não há versão publicada, ou este computador não alcança o GitHub.",
  ],
  [
    "This build has no release repository, and there is no installed release to follow. Install a published Turno build to get releases.",
    "Esta versão não tem repositório de versões, e não há uma versão instalada para seguir. Instale uma versão publicada do Turno para receber atualizações.",
  ],
  [
    "OpenBot was opened as an administrator, and this step can't run that way. Quit OpenBot and open it again normally.",
    "O Turno foi aberto como administrador, e esta etapa não funciona assim. Feche o Turno e abra de novo normalmente.",
  ],
  [
    "Windows needs a restart to finish turning on a feature OpenBot needs. Restart Windows, then open OpenBot again.",
    "O Windows precisa reiniciar para concluir a ativação de um recurso de que o Turno precisa. Reinicie o Windows e abra o Turno de novo.",
  ],
  [
    "OpenBot needs to restart the software it runs on, and can't while it runs. Quit OpenBot, restart your computer, then open OpenBot again.",
    "O Turno precisa reiniciar o software em que funciona, e não consegue com ele rodando. Feche o Turno, reinicie o computador e abra o Turno de novo.",
  ],
  [
    "There isn't enough disk space to prepare this computer for OpenBot. Free up some space, then try again.",
    "Não há espaço em disco suficiente para preparar este computador para o Turno. Libere espaço e tente de novo.",
  ],
  [
    "OpenBot couldn't prepare this computer to run it. Try again.",
    "O Turno não conseguiu preparar este computador para funcionar. Tente de novo.",
  ],
  /*
   * The agents' own preparation (#445). The Rust side said this in Portuguese inside the message,
   * so a person running the app in English read Portuguese on a failure screen. The sentence below
   * is the English one it emits now (Vértice, #443), and this is its Portuguese.
   */
  [
    "Turno couldn't prepare the agents. Try again.",
    "O Turno não conseguiu preparar os agentes. Tente novamente.",
  ],
  [
    "Install Compose v2: `sudo apt install docker-compose-v2` on Debian or Ubuntu, or `sudo dnf install docker-compose` on Fedora.",
    "Instale o Compose v2: `sudo apt install docker-compose-v2` no Debian ou Ubuntu, ou `sudo dnf install docker-compose` no Fedora.",
  ],
  [
    "Install Compose v2: either install Docker Desktop, or download `docker-compose` from github.com/docker/compose/releases and put it in a folder on your PATH.",
    "Instale o Compose v2: instale o Docker Desktop, ou baixe o `docker-compose` em github.com/docker/compose/releases e coloque em uma pasta do seu PATH.",
  ],
  [
    "Install Compose v2: `brew install docker-compose`, or install Docker Desktop, and make sure `docker-compose` is on PATH.",
    "Instale o Compose v2: `brew install docker-compose`, ou instale o Docker Desktop, e confira que `docker-compose` está no PATH.",
  ],
  [
    "Install a released version of Turno to get updates.",
    "Instale uma versão publicada do Turno para receber atualizações.",
  ],
  [
    "Turno couldn't check for updates",
    "O Turno não conseguiu procurar atualizações",
  ],
  [
    "Check your internet connection and try again.",
    "Confira sua conexão com a internet e tente de novo.",
  ],
  [
    "Commands on this computer are set to never run.",
    "Os comandos neste computador estão definidos para nunca rodar.",
  ],
  [
    "Docker Desktop is starting in its own window. If it asks you to accept its terms or sign in, do that there. OpenBot comes back when Docker is ready.",
    "O Docker Desktop está abrindo na janela dele. Se ele pedir para aceitar os termos ou entrar na conta, faça isso lá. O Turno volta quando o Docker estiver pronto.",
  ],
  [
    "Docker Desktop hasn't started yet. It may be waiting for you in its own window. Accept its terms or sign in there, and OpenBot carries on by itself.",
    "O Docker Desktop ainda não abriu. Ele pode estar esperando por você na janela dele. Aceite os termos ou entre na conta lá, e o Turno segue sozinho.",
  ],
  [
    "OpenBot could not open Docker Desktop. Open it yourself, then try again.",
    "O Turno não conseguiu abrir o Docker Desktop. Abra você mesmo e tente de novo.",
  ],
  [
    'There is no Bot called "{id}" to install.',
    'Não existe um agente chamado "{id}" para instalar.',
  ],
  [
    "OpenBot can't install the software it runs on on this kind of computer.",
    "O Turno não consegue instalar o software em que funciona neste tipo de computador.",
  ],
  [
    "OpenBot could not download the software it needs to run. Check the internet connection and try again.",
    "O Turno não conseguiu baixar o software de que precisa para funcionar. Confira a conexão com a internet e tente de novo.",
  ],
  [
    "The password prompt was closed, so Podman isn't installed yet; asking again.",
    "A janela de senha foi fechada, então o Podman ainda não está instalado; pedindo de novo.",
  ],
  [
    "OpenBot needs your password to install the software it runs on.",
    "O Turno precisa da sua senha para instalar o software em que funciona.",
  ],
  [
    "OpenBot stopped before installing the software it runs on. Start again when you're ready.",
    "O Turno parou antes de instalar o software em que funciona. Inicie de novo quando quiser.",
  ],
  [
    "OpenBot installed the software it runs on, but can't find it afterwards. Install Podman Desktop, then start OpenBot again.",
    "O Turno instalou o software em que funciona, mas não o encontra depois. Instale o Podman Desktop e inicie o Turno de novo.",
  ],
  [
    "Podman {PODMAN} and Compose {COMPOSE} installed.",
    "Podman {PODMAN} e Compose {COMPOSE} instalados.",
  ],
  [
    "OpenBot refused an invalid CLI digest",
    "O Turno recusou um código de verificação inválido do programa",
  ],
  [
    "OpenBot has no record of that back end",
    "O Turno não tem registro desse servidor",
  ],
  [
    "OpenBot started a newer sign-in. Finish it in the newest tab OpenBot opened, or close this one.",
    "O Turno iniciou um login mais novo. Termine na aba mais recente que o Turno abriu, ou feche esta.",
  ],
  ["OpenBot already has this sign-in", "O Turno já tem este login"],
  [
    "You can close this tab and go back to OpenBot.",
    "Você pode fechar esta aba e voltar para o Turno.",
  ],
  [
    "To use a different ChatGPT account, sign in again from OpenBot.",
    "Para usar outra conta do ChatGPT, entre de novo pelo Turno.",
  ],
  [
    "OpenBot stopped waiting for it. Start the sign-in again from OpenBot.",
    "O Turno parou de esperar. Inicie o login de novo pelo Turno.",
  ],
  [
    "OpenBot could not download one of the parts it needs. That version may not have been published yet. Check for an OpenBot update, and try again.",
    "O Turno não conseguiu baixar uma das peças de que precisa. Essa versão pode ainda não ter sido publicada. Procure uma atualização do Turno e tente de novo.",
  ],
  [
    "Something else on this computer is using a port OpenBot needs. Close it, or restart the computer, and try again.",
    "Outra coisa neste computador está usando uma porta de que o Turno precisa. Feche-a, ou reinicie o computador, e tente de novo.",
  ],
  [
    "This computer has run out of disk space, so OpenBot could not finish. Free some space and try again.",
    "Este computador ficou sem espaço em disco, então o Turno não conseguiu terminar. Libere espaço e tente de novo.",
  ],
  [
    "OpenBot can't reach the software it runs on. If you use Docker Desktop, open it and wait for it to start. Then try again.",
    "O Turno não alcança o software em que funciona. Se você usa o Docker Desktop, abra-o e espere ele iniciar. Depois tente de novo.",
  ],
  [
    "OpenBot was refused permission for something it needed. The details below say what, and are worth sending to whoever set this up.",
    "O Turno não recebeu uma permissão de que precisava. Os detalhes abaixo dizem qual, e valem ser enviados a quem preparou isto.",
  ],
  [
    "Something went wrong while setting OpenBot up. The details below are worth sending to whoever set this up.",
    "Algo deu errado ao preparar o Turno. Os detalhes abaixo valem ser enviados a quem preparou isto.",
  ],
  [
    "Google sign-in needs this OpenBot build's registered desktop OAuth client. Use an API key until it is configured.",
    "O login com Google precisa do cliente OAuth de desktop registrado desta versão do Turno. Use uma chave de API até ele ser configurado.",
  ],
  [
    "Unbiased AI sign-in is temporarily unavailable. Try again shortly.",
    "O login da Unbiased AI está temporariamente indisponível. Tente de novo em instantes.",
  ],
  [
    "OpenBot Desktop: lets the Recorder find this computer's OpenBot",
    "Turno Desktop: deixa o Gravador encontrar o Turno deste computador",
  ],
  [
    "OpenBot could not inspect its Windows host processes.",
    "O Turno não conseguiu inspecionar os processos do Windows do computador.",
  ],
  [
    "Preparing this computer to run OpenBot. This takes a few minutes the first time.",
    "Preparando este computador para executar o Turno. Na primeira vez, leva alguns minutos.",
  ],
  [
    "Starting the software OpenBot runs on.",
    "Iniciando o software em que o Turno funciona.",
  ],
  [
    "Checking that the software OpenBot runs on is ready.",
    "Conferindo se o software em que o Turno funciona está pronto.",
  ],
  [
    "The software OpenBot runs on is ready.",
    "O software em que o Turno funciona está pronto.",
  ],
  [
    "Downloading the software OpenBot runs on.",
    "Baixando o software em que o Turno funciona.",
  ],
  [
    "Installing the software OpenBot runs on.",
    "Instalando o software em que o Turno funciona.",
  ],
  [
    "The install was not allowed, so OpenBot does not have the software it needs yet. Press Start to try again.",
    "A instalação não foi permitida, então o Turno ainda não tem o software de que precisa. Aperte Iniciar para tentar de novo.",
  ],
  [
    "OpenBot couldn't save your apps securely. Check access to its folder, then choose Connect apps.",
    "O Turno não conseguiu guardar seus aplicativos com segurança. Confira o acesso à pasta dele e escolha Conectar aplicativos.",
  ],
  [
    "OpenBot couldn't connect your apps. Check your connection, then choose Connect apps. If it keeps happening, ask an admin.",
    "O Turno não conseguiu conectar seus aplicativos. Confira sua conexão e escolha Conectar aplicativos. Se continuar assim, peça ajuda a quem administra.",
  ],
  [
    "OpenBot couldn't read this installation's app settings. Check access to its folder, then choose Connect apps.",
    "O Turno não conseguiu ler as configurações de aplicativos desta instalação. Confira o acesso à pasta dele e escolha Conectar aplicativos.",
  ],
  [
    "OpenBot cannot find Docker Desktop. Install it, then try again.",
    "O Turno não encontra o Docker Desktop. Instale-o e tente de novo.",
  ],
  [
    "OpenBot has no local evaluation progress to continue.",
    "O Turno não tem progresso de avaliação local para continuar.",
  ],
  [
    "OpenBot refused to skip or repeat a local evaluation step.",
    "O Turno recusou pular ou repetir uma etapa da avaliação local.",
  ],
  [
    "That saved endpoint key is unavailable for this address. Enter its API key again.",
    "A chave salva deste endereço não está disponível. Digite a chave de API de novo.",
  ],
  [
    "OpenBot could not prepare the endpoint key for saving.",
    "O Turno não conseguiu preparar a chave do endereço para salvar.",
  ],
  [
    "The Bot's local port setting is invalid. Try Start again.",
    "A porta local configurada para o agente não é válida. Tente Iniciar de novo.",
  ],
  [
    "This deployment does not identify the software OpenBot needs to install.",
    "Esta instalação não informa qual software o Turno precisa instalar.",
  ],
  ["Stopping OpenBot.", "Parando o Turno."],
  ["Starting OpenBot.", "Iniciando o Turno."],
  ["Putting your data back.", "Devolvendo seus dados."],
  [
    "OpenBot is back on the version it had.",
    "O Turno voltou para a versão que tinha.",
  ],
  [
    "Updating OpenBot. Your Bots, sign-ins and data stay as they are.",
    "Atualizando o Turno. Seus agentes, logins e dados continuam como estão.",
  ],
  [
    "OpenBot could not access its credential cache. Restart OpenBot and try again.",
    "O Turno não conseguiu acessar o cofre de credenciais dele. Reinicie o Turno e tente de novo.",
  ],
  [
    "Turno couldn't install the update",
    "O Turno não conseguiu instalar a atualização",
  ],
  [
    "Docker Desktop doesn't give Turno enough CPUs, memory or disk space.",
    "O Docker Desktop não dá ao Turno CPUs, memória ou espaço em disco suficientes.",
  ],
  /*
   * WIN-ERR-PT (#97): the sentences the installation layer itself writes. Each of these is a
   * `Problem::plain`/`Problem::with` in `src-tauri`, and each was reachable in English on a pt-BR
   * screen. The one from the Windows capture is the first of them, and it went untranslated because
   * the dictionary had its neighbour from `install.rs` ("the software it needs") and not this one
   * from `main.rs` ("what it needs"). `src/i18n.test.ts` now scans the Rust for these, so the next
   * one cannot be forgotten.
   */
  [
    "OpenBot could not download what it needs to run. Check the internet connection and try again.",
    "O Turno não conseguiu baixar o que precisa para funcionar. Confira a conexão com a internet e tente de novo.",
  ],
  [
    "OpenBot could not download its new version. Check the internet connection and try again.",
    "O Turno não conseguiu baixar a nova versão. Confira a conexão com a internet e tente de novo.",
  ],
  [
    "The sign-in was stopped. Start it again.",
    "O login foi interrompido. Comece de novo.",
  ],
  [
    "The sign-in did not start. Try again.",
    "O login não começou. Tente de novo.",
  ],
  [
    "Only Windows needs Windows Subsystem for Linux.",
    "Só o Windows precisa do Windows Subsystem for Linux.",
  ],
  ["Only Windows restarts from here.", "Só o Windows reinicia a partir daqui."],
  [
    "Docker Desktop didn't start. Open it and finish anything it shows, then try again.",
    "O Docker Desktop não abriu. Abra-o, conclua o que ele mostrar e tente de novo.",
  ],
  [
    "Wait for the current startup or installation to finish.",
    "Espere a inicialização ou a instalação atual terminar.",
  ],
  [
    "Select this installation and stop the other installation before updating.",
    "Escolha esta instalação e pare a outra instalação antes de atualizar.",
  ],
  [
    "The local installation did not finish. Try again.",
    "A instalação local não terminou. Tente de novo.",
  ],
  [
    "The selected installation changed. Try Start again.",
    "A instalação escolhida mudou. Tente iniciar de novo.",
  ],
  [
    "The leftover data changed after it was shown. Try Start again to see what is left now.",
    "Os dados que sobraram mudaram depois de mostrados. Tente iniciar de novo para ver o que resta agora.",
  ],
  [
    "This installation is already configured or has its original encryption key. Its data cannot be reset here.",
    "Esta instalação já está configurada ou tem a chave de criptografia original. Os dados dela não podem ser apagados daqui.",
  ],
  [
    "Confirm that you want to start fresh and keep the old database in a dated backup.",
    "Confirme que você quer começar do zero e guardar o banco antigo em uma cópia com data.",
  ],
  [
    "OpenBot found data from a previous installation, such as Bots' files and browser sign-ins. OpenBot will not reuse it in a new installation. Restore the previous installation's folder to keep it, or choose Start fresh to remove it.",
    "O Turno encontrou dados de uma instalação anterior, como arquivos de agentes e logins do navegador. O Turno não vai reaproveitá-los em uma instalação nova. Restaure a pasta da instalação anterior para mantê-los ou escolha Começar do zero para removê-los.",
  ],
  [
    "Local folder access could not start.",
    "Não foi possível iniciar o acesso à pasta local.",
  ],
  [
    "Local folder access could not restart.",
    "Não foi possível reiniciar o acesso à pasta local.",
  ],
  /*
   * O ACESSO À PASTA DA EMPRESA (#551). As frases nasceram com o nome novo do produto, o que
   * escondia a falta de tradução do teste: ele supunha que "Turno" já era português.
   */
  [
    "Start OpenBot on this computer once so folder access can install its sandbox.",
    "Inicie o Turno neste computador uma vez para o acesso à pasta poder instalar o sandbox.",
  ],
  [
    "Folder access could not find the sandbox image for this computer.",
    "O acesso à pasta não encontrou a imagem do sandbox para este computador.",
  ],
  [
    "OpenBot could not keep this company's folder session in the credential vault.",
    "O Turno não conseguiu guardar a sessão de pasta desta empresa no cofre de credenciais.",
  ],
  [
    "Folder access could not restart for this company.",
    "Não foi possível reiniciar o acesso à pasta desta empresa.",
  ],
  [
    "Folder access could not start for this company.",
    "Não foi possível iniciar o acesso à pasta desta empresa.",
  ],
  [
    "Folder access could not start because this window's server address is not valid.",
    "Não foi possível iniciar o acesso à pasta: o endereço do servidor desta janela não é válido.",
  ],
  [
    "Folder access could not start because this window's server address is not a plain server address.",
    "Não foi possível iniciar o acesso à pasta: o endereço do servidor desta janela não é um endereço de servidor simples.",
  ],
  [
    "This company's folder access needs your member session. Sign in again in this window.",
    "O acesso à pasta desta empresa precisa da sua sessão de membro. Entre de novo nesta janela.",
  ],
  [
    "This company's folder session is not valid. Sign in again in this window.",
    "A sessão de pasta desta empresa não é válida. Entre de novo nesta janela.",
  ],
  [
    "Folder access could not identify this desktop. Try again in this window.",
    "O acesso à pasta não conseguiu identificar este computador. Tente de novo nesta janela.",
  ],
  ["Kernel inspection failed", "Não foi possível conferir o kernel"],
  [
    "Installing the software OpenBot needs did not finish. Try again.",
    "A instalação do software de que o Turno precisa não terminou. Tente de novo.",
  ],
  [
    "OpenBot could not check the software it runs on. Try again.",
    "O Turno não conseguiu conferir o software em que funciona. Tente de novo.",
  ],
  [
    "OpenBot could not check which software to install.",
    "O Turno não conseguiu conferir qual software instalar.",
  ],
  [
    "OpenBot could not finish starting. Try Start again, or share the details below for help.",
    "O Turno não conseguiu terminar de iniciar. Tente iniciar de novo ou compartilhe os detalhes abaixo para pedir ajuda.",
  ],
  [
    "OpenBot could not finish stopping. Try Stop OpenBot again.",
    "O Turno não conseguiu terminar de encerrar. Tente encerrar de novo.",
  ],
  [
    "OpenBot could not finish stopping its work.",
    "O Turno não conseguiu terminar de encerrar o trabalho dele.",
  ],
  [
    "OpenBot could not find available local ports. Try Start again.",
    "O Turno não conseguiu achar portas locais livres. Tente iniciar de novo.",
  ],
  [
    "OpenBot could not install the software it needs. Try again.",
    "O Turno não conseguiu instalar o software de que precisa. Tente de novo.",
  ],
  [
    "OpenBot could not open its window.",
    "O Turno não conseguiu abrir a janela dele.",
  ],
  [
    "OpenBot could not navigate to its app.",
    "O Turno não conseguiu abrir o aplicativo dele.",
  ],
  [
    "OpenBot could not prepare its container API. Try again.",
    "O Turno não conseguiu preparar a API de contêiner dele. Tente de novo.",
  ],
  [
    "OpenBot could not read its settings.",
    "O Turno não conseguiu ler as configurações dele.",
  ],
  [
    "OpenBot could not read its installation folder.",
    "O Turno não conseguiu ler a pasta de instalação dele.",
  ],
  [
    "OpenBot could not read its local ports.",
    "O Turno não conseguiu ler as portas locais dele.",
  ],
  [
    "OpenBot could not read the connection settings for its back end.",
    "O Turno não conseguiu ler as configurações de conexão do servidor dele.",
  ],
  [
    "OpenBot could not read what stopped it.",
    "O Turno não conseguiu ler o que o interrompeu.",
  ],
  [
    "OpenBot could not read the saved ChatGPT sign-in.",
    "O Turno não conseguiu ler o login do ChatGPT salvo.",
  ],
  [
    "OpenBot could not save its local evaluation progress. Check that the installation folder is writable, then try again.",
    "O Turno não conseguiu salvar o progresso da avaliação local. Confira se a pasta de instalação permite escrita e tente de novo.",
  ],
  [
    "OpenBot could not save the model sign-in. Try Start again.",
    "O Turno não conseguiu salvar o login do modelo. Tente iniciar de novo.",
  ],
  [
    "OpenBot could not save the software it downloaded. Check there is free disk space and try again.",
    "O Turno não conseguiu salvar o software que baixou. Confira se há espaço livre em disco e tente de novo.",
  ],
  [
    "OpenBot could not start the installer for the software it needs.",
    "O Turno não conseguiu iniciar o instalador do software de que precisa.",
  ],
  [
    "OpenBot could not back up its database, so it did not update.",
    "O Turno não conseguiu fazer cópia de segurança do banco de dados, então não atualizou.",
  ],
  [
    "OpenBot could not put its database back.",
    "O Turno não conseguiu restaurar o banco de dados dele.",
  ],
  [
    "OpenBot could not put its previous version's files back.",
    "O Turno não conseguiu restaurar os arquivos da versão anterior dele.",
  ],
  [
    "OpenBot could not clear its previous shutdown notice.",
    "O Turno não conseguiu limpar o aviso de encerramento anterior.",
  ],
  [
    "OpenBot could not read its previous shutdown notice.",
    "O Turno não conseguiu ler o aviso de encerramento anterior.",
  ],
  [
    "OpenBot could not record a shutdown problem.",
    "O Turno não conseguiu registrar um problema no encerramento.",
  ],
  [
    "OpenBot could not remember this installation for next time.",
    "O Turno não conseguiu guardar esta instalação para a próxima vez.",
  ],
  [
    "OpenBot could not inspect or stop its host processes.",
    "O Turno não conseguiu inspecionar nem parar os processos dele no computador.",
  ],
  [
    "OpenBot could not read its recorded host processes.",
    "O Turno não conseguiu ler os processos dele registrados no computador.",
  ],
  [
    "OpenBot could not record its host processes.",
    "O Turno não conseguiu registrar os processos dele no computador.",
  ],
  [
    "OpenBot could not remove its recorded host processes.",
    "O Turno não conseguiu remover os processos dele registrados no computador.",
  ],
  [
    "OpenBot could not read the Bot's local port.",
    "O Turno não conseguiu ler a porta local do agente.",
  ],
  [
    "OpenBot could not access the place it keeps your sign-in details.",
    "O Turno não conseguiu acessar o lugar onde guarda seus dados de login.",
  ],
  [
    "OpenBot could not read your saved sign-in details on this computer.",
    "O Turno não conseguiu ler seus dados de login salvos neste computador.",
  ],
  [
    "OpenBot could not read your sign-in details from this computer's protected storage.",
    "O Turno não conseguiu ler seus dados de login do armazenamento protegido deste computador.",
  ],
  [
    "OpenBot could not save your sign-in details on this computer.",
    "O Turno não conseguiu salvar seus dados de login neste computador.",
  ],
  [
    "OpenBot could not save your sign-in details to this computer's protected storage.",
    "O Turno não conseguiu salvar seus dados de login no armazenamento protegido deste computador.",
  ],
  [
    "OpenBot could not remove a saved credential on this computer.",
    "O Turno não conseguiu remover uma credencial salva neste computador.",
  ],
  [
    "OpenBot could not make your saved sign-in details private to your account.",
    "O Turno não conseguiu tornar seus dados de login privados da sua conta.",
  ],
  [
    "OpenBot could not record the saved connections. Your previous settings are kept; try Start again.",
    "O Turno não conseguiu registrar as conexões salvas. Suas configurações anteriores foram mantidas; tente iniciar de novo.",
  ],
  [
    "OpenBot cannot find Docker Desktop. Install it, then try again.",
    "O Turno não encontra o Docker Desktop. Instale-o e tente de novo.",
  ],
  [
    "OpenBot Desktop could not find your home folder.",
    "O Turno não conseguiu encontrar sua pasta pessoal.",
  ],
  [
    "OpenBot Desktop could not add the Recorder to your browser.",
    "O Turno não conseguiu adicionar o Gravador ao seu navegador.",
  ],
  [
    "OpenBot Desktop could not set up the Recorder.",
    "O Turno não conseguiu preparar o Gravador.",
  ],
  [
    "Move OpenBot Desktop to Applications to let the Recorder find it.",
    "Mova o Turno para Aplicativos para o Gravador encontrá-lo.",
  ],
  [
    "OpenBot can't install the software it runs on on this kind of computer.",
    "O Turno não consegue instalar o software em que funciona neste tipo de computador.",
  ],
  [
    "OpenBot can't install the software it runs on on an Intel Mac. Install Docker Desktop or Podman Desktop, then start OpenBot again.",
    "O Turno não consegue instalar o software em que funciona num Mac com Intel. Instale o Docker Desktop ou o Podman Desktop e abra o Turno de novo.",
  ],
  [
    "OpenBot can't install the software it needs on this system. Install the podman package with your system's package manager, then start OpenBot again.",
    "O Turno não consegue instalar o software de que precisa neste sistema. Instale o pacote podman com o gerenciador de pacotes do sistema e abra o Turno de novo.",
  ],
  [
    "On Linux, the software OpenBot runs on comes from your system's own packages. Install the podman package, then start OpenBot again.",
    "No Linux, o software em que o Turno funciona vem dos pacotes do próprio sistema. Instale o pacote podman e abra o Turno de novo.",
  ],
  ["Your Podman machine has", "Sua máquina Podman tem"],
  [
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the key is the source template the i18n test matches.
    "Your Podman machine doesn't have enough ${listed(short.map((resource) => resourceName[resource]))} for Turno.",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the key is the source template the i18n test matches.
    "Sua máquina Podman não tem ${listed(short.map((resource) => resourceName[resource]))} suficiente para o Turno.",
  ],
  [
    "Turno can't reach the software it runs on. Retry to start it again.",
    "O Turno não consegue alcançar o software em que funciona. Tente iniciar de novo.",
  ],
  [
    "Turno couldn't resize your Podman machine. Use the steps below instead.",
    "O Turno não conseguiu redimensionar sua máquina Podman. Use os passos abaixo.",
  ],
  ["Turno can fix this for you", "O Turno pode resolver isso para você"],
  ["Make your Podman machine bigger", "Aumente sua máquina Podman"],
  [
    "Resizing restarts your Podman machine with",
    "Redimensionar reinicia sua máquina Podman com",
  ],
  [
    ". Anything running in it stops for a moment and starts again. Nothing else about it changes.",
    ". O que estiver rodando nela para por um instante e volta. Nada mais nela muda.",
  ],
  [
    "Restarting your Podman machine with more room. This takes about a minute.",
    "Reiniciando sua máquina Podman com mais espaço. Isso leva cerca de um minuto.",
  ],
  ["Resize my Podman", "Redimensionar meu Podman"],
  [
    "Run these commands in Terminal, one at a time.",
    "Execute estes comandos no Terminal, um de cada vez.",
  ],
  ["Stop your Podman machine.", "Pare sua máquina Podman."],
  ["Give it more room.", "Dê mais espaço a ela."],
  ["Start it again.", "Inicie-a de novo."],
  ["Come back here and click Retry.", "Volte aqui e clique em Tentar de novo."],
  [
    "Docker's installer stopped before it finished.",
    "O instalador do Docker parou antes de terminar.",
  ],
  [
    "Docker wasn't updated. Finish the update in Docker's window, then try again.",
    "O Docker não foi atualizado. Conclua a atualização na janela do Docker e tente de novo.",
  ],
  /*
   * AS FRASES QUE JÁ NASCERAM COM O NOME NOVO. O Rust passou a escrever "Turno" onde antes dizia
   * "OpenBot", e `translate` procura a forma antiga antes de desistir; estas não tinham par nenhum.
   * O teste de i18n as pulava por supor que "Turno" no meio já era português (corrigido lá também).
   */
  ["read the install secret state", "ler o estado do segredo de instalação"],
  ["stage the new install secret", "preparar o novo segredo de instalação"],
  ["confirm the new install secret", "confirmar o novo segredo de instalação"],
  [
    "cancel the staged install secret",
    "cancelar o segredo de instalação preparado",
  ],
  [
    "Turno could not ask its app to open.",
    "O Turno não conseguiu pedir ao aplicativo que abrisse.",
  ],
  [
    "Turno could not open its app.",
    "O Turno não conseguiu abrir o aplicativo dele.",
  ],
  [
    "Turno could not reach its app.",
    "O Turno não conseguiu se conectar ao aplicativo dele.",
  ],
  [
    "Turno has no installation secret to rotate.",
    "O Turno não tem um segredo de instalação para trocar.",
  ],
  [
    "What the earlier installation left has changed since you confirmed it, so nothing was removed. Try Start again.",
    "O que a instalação anterior deixou mudou desde que você confirmou, então nada foi removido. Tente iniciar de novo.",
  ],
  [
    "Turno couldn't save your choice on this computer. Try again.",
    "O Turno não conseguiu salvar sua escolha neste computador. Tente de novo.",
  ],
  [
    "Turno has no configuration folder on this computer.",
    "O Turno não tem pasta de configuração neste computador.",
  ],
  [
    "Turno couldn't keep your account on this computer. Try again.",
    "O Turno não conseguiu manter sua conta neste computador. Tente de novo.",
  ],
  [
    "Sign in to your Turno account to open the app. It is only once: after that, Turno opens without the internet.",
    "Entre na sua conta do Turno para abrir o aplicativo. É só uma vez: depois disso, o Turno abre sem internet.",
  ],
  [
    "Turno couldn't do that. Try again.",
    "O Turno não conseguiu fazer isso. Tente de novo.",
  ],
  [
    "Turno couldn't open its connection on this computer. Try again.",
    "O Turno não conseguiu abrir a conexão dele neste computador. Tente de novo.",
  ],
  [
    "Turno on this computer couldn't finish stopping, so the app didn't connect. Try again.",
    "O Turno neste computador não conseguiu terminar de encerrar, então o aplicativo não se conectou. Tente de novo.",
  ],
  [
    "OpenBot could not open its reconnecting screen.",
    "O Turno não conseguiu abrir a tela de reconexão.",
  ],
  // #69: as frases abaixo passaram a dizer Turno no Rust e precisam da tradução já existente
  // ou desta nova, porque a tela em pt-BR não pode cair no inglês.
  [
    "Run Turno Desktop from its AppImage file to let the Recorder find it.",
    "Execute o Turno Desktop a partir do arquivo AppImage para o Recorder encontrá-lo.",
  ],
  [
    "Turno couldn't check for a Docker update. Try again.",
    "O Turno não conseguiu verificar se há uma atualização do Docker. Tente de novo.",
  ],
  [
    "Turno couldn't download the Docker update. Try again.",
    "O Turno não conseguiu baixar a atualização do Docker. Tente de novo.",
  ],
  [
    "Turno stopped before Docker was updated. Start again when you're ready.",
    "O Turno parou antes de o Docker ser atualizado. Inicie de novo quando quiser.",
  ],
  [
    "Turno couldn't finish installing the software it runs on. Try again.",
    "O Turno não conseguiu terminar de instalar o software de que precisa para funcionar. Tente de novo.",
  ],
  [
    "Turno updated Podman, but couldn't start it again. Try again.",
    "O Turno atualizou o Podman, mas não conseguiu iniciá-lo de novo. Tente de novo.",
  ],
  [
    "Turno is already starting or finishing a cancelled startup. Wait for it to finish, then try again.",
    "O Turno já está iniciando ou terminando uma inicialização cancelada. Espere terminar e tente de novo.",
  ],
  [
    "Turno startup was cancelled by Stop. Start again when you are ready.",
    "A inicialização do Turno foi cancelada por Parar. Inicie de novo quando quiser.",
  ],
  [
    "Turno installed the software it runs on, but it isn't answering yet. Try again.",
    "O Turno instalou o software de que precisa para funcionar, mas ele ainda não responde. Tente de novo.",
  ],
  ["Turno is already updating.", "O Turno já está se atualizando."],
  [
    "Turno is already updating. Wait for it to finish before starting.",
    "O Turno já está se atualizando. Espere terminar antes de iniciar.",
  ],
  [
    "Turno stopped before it finished updating, and the version it had is back in place.",
    "O Turno parou antes de terminar a atualização, e a versão que ele tinha voltou ao lugar.",
  ],
  ["That isn't a version of Turno.", "Essa não é uma versão do Turno."],
  [
    "This build of Turno can't update itself.",
    "Esta versão do Turno não consegue se atualizar sozinha.",
  ],
  [
    "Turno was stopped before the update was installed.",
    "O Turno foi parado antes de a atualização ser instalada.",
  ],
  ["Turno is already up to date.", "O Turno já está atualizado."],
  [
    "Turno is updating. Wait for it to finish before repairing.",
    "O Turno está se atualizando. Espere terminar antes de reparar.",
  ],
  [
    "Turno couldn't start the software it runs on. Try again.",
    "O Turno não conseguiu iniciar o software de que precisa para funcionar. Tente de novo.",
  ],
  [
    "Turno set up the software it runs on, but it is still not answering. Try again.",
    "O Turno preparou o software de que precisa para funcionar, mas ele ainda não responde. Tente de novo.",
  ],
  [
    "Turno is quitting. Start it again to continue.",
    "O Turno está encerrando. Inicie de novo para continuar.",
  ],
  [
    "This installation's saved encryption key is missing, invalid, or public. Restore its original private key from backup, or get help preserving its saved data. Turno will not replace the key automatically.",
    "A chave de criptografia salva desta instalação está ausente, inválida ou é pública. Restaure a chave privada original do backup ou peça ajuda para preservar os dados salvos. O Turno não substitui a chave automaticamente.",
  ],
  [
    "Turno still owns running services. Choose Stop Turno before resetting leftover data.",
    "O Turno ainda tem serviços em execução. Escolha Parar o Turno antes de redefinir os dados restantes.",
  ],
  [
    "Turno is updating. Wait for it to finish before starting.",
    "O Turno está se atualizando. Espere terminar antes de iniciar.",
  ],
  [
    "Turno still has services from another installation to stop. Choose Stop Turno before starting in a different folder.",
    "O Turno ainda tem serviços de outra instalação para parar. Escolha Parar o Turno antes de iniciar em outra pasta.",
  ],
  [
    "Turno couldn't restart with its new network settings. Try Start again.",
    "O Turno não conseguiu reiniciar com as novas configurações de rede. Tente Iniciar de novo.",
  ],
  [
    "Turno's virtual machine did not start.",
    "A máquina virtual do Turno não iniciou.",
  ],
  [
    "Turno couldn't start its virtual machine. Try Start again.",
    "O Turno não conseguiu iniciar a máquina virtual. Tente Iniciar de novo.",
  ],
  [
    "Part of Turno stopped during startup.",
    "Parte do Turno parou durante a inicialização.",
  ],
  [
    "Turno returned an invalid app destination.",
    "O Turno retornou um destino de aplicativo inválido.",
  ],
  [
    "Turno returned an invalid app address.",
    "O Turno retornou um endereço de aplicativo inválido.",
  ],
  [
    "Turno kept the back end's key but could not remove it from its settings file.",
    "O Turno manteve a chave do back end, mas não conseguiu removê-la do arquivo de configurações.",
  ],
  [
    "Turno kept the old database in {}. The old volume could not be removed.",
    "O Turno manteve o banco antigo em {}. O volume antigo não pôde ser removido.",
  ],
  [
    "Turno could not remove {name}. {}",
    "O Turno não conseguiu remover {name}. {}",
  ],
  [
    "Turno couldn't prepare its settings on this computer. Try again.",
    "O Turno não conseguiu preparar as configurações neste computador. Tente de novo.",
  ],
  [
    "Turno couldn't read its installation's settings. Repair the installation.",
    "O Turno não conseguiu ler as configurações da instalação. Repare a instalação.",
  ],
  [
    "Part of Turno's installation is missing. Repair the installation.",
    "Parte da instalação do Turno está faltando. Repare a instalação.",
  ],
  [
    "Turno couldn't prepare its sign-in folder. Try again.",
    "O Turno não conseguiu preparar a pasta de login. Tente de novo.",
  ],
  [
    "Turno couldn't check on its own services. Try again.",
    "O Turno não conseguiu verificar os próprios serviços. Tente de novo.",
  ],
  [
    "Turno couldn't save which parts of Turno belong to this installation. Try again.",
    "O Turno não conseguiu salvar quais partes do Turno pertencem a esta instalação. Tente de novo.",
  ],
  [
    "Turno found the data of your earlier installation, but another copy of Turno on this computer is using it right now, from {}. Stop that copy, then try again. Nothing was changed or deleted.",
    "O Turno encontrou os dados da sua instalação anterior, mas outra cópia do Turno neste computador os está usando agora, em {}. Pare essa cópia e tente de novo. Nada foi alterado nem apagado.",
  ],
  [
    "Part of Turno didn't pass its download check. Repair the installation.",
    "Parte do Turno não passou na verificação de download. Repare a instalação.",
  ],
  [
    "Turno needs permission to read saved credentials for this action.",
    "O Turno precisa de permissão para ler as credenciais salvas para esta ação.",
  ],
  [
    "Turno couldn't save your apps securely. Check access to its folder, then choose Connect apps.",
    "O Turno não conseguiu salvar seus aplicativos com segurança. Verifique o acesso à pasta dele e escolha Conectar aplicativos.",
  ],
  [
    "Turno's app settings aren't valid. Ask an admin to check them.",
    "As configurações de aplicativos do Turno não são válidas. Peça a um administrador para verificá-las.",
  ],
  [
    "Turno couldn't read this installation's app settings. Check access to its folder, then choose Connect apps.",
    "O Turno não conseguiu ler as configurações de aplicativos desta instalação. Verifique o acesso à pasta dele e escolha Conectar aplicativos.",
  ],
  [
    "PostgreSQL is still recovering. Wait a moment and try again.",
    "O PostgreSQL ainda está se recuperando. Espere um momento e tente de novo.",
  ],
];

/** Palavras soltas que só valem dentro de um trecho da tela: o nome da seção na barra de etapas. */
export const IN_SECTIONS: Readonly<Record<string, string>> = {
  Account: "Conta",
  Install: "Instalação",
  AI: "IA",
  Start: "Início",
};
