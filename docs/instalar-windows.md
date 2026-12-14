# Instalar o Turno no Windows

O Turno roda no seu computador. Na primeira vez ele baixa alguns gigabytes: reserve um tempo, e
mais ainda em internet lenta. A preparação pode pedir uma reinicialização do Windows.

## O que você precisa

- **Windows 11**, ou Windows 10 a partir da 21H2, em **64 bits**. Windows em ARM não é suportado.
- **4 núcleos** e **8 GB de memória** (16 GB deixam o computador mais confortável).
- **40 GB livres em disco.**
- **Permissão de administrador** na primeira preparação. Se a sua conta não for administradora,
  peça a alguém que seja.
- **O e-mail do convite**, e o link que veio nele.

## 1. Criar a conta

O link do convite abre a página de entrada do Turno no seu navegador.

1. Escolha **Criar conta** e defina uma senha, ou entre com o Google — sempre com o **mesmo e-mail**
   do convite. O endereço já vem preenchido e não pode ser trocado.
2. Quando a conta estiver criada, a página mostra **"Sua conta está pronta"**, com o seu e-mail, e o
   botão **Baixar o Turno**.

É esta conta que vai abrir o Turno no computador. Depois de entrar uma vez, o app abre sem internet.

## 2. Instalar

1. Na página **"Sua conta está pronta"**, clique em **Baixar o Turno** e depois em
   **Baixar para Windows** (https://turnoagents.com/baixar). O arquivo chama-se
   `Turno-windows-x64-setup.exe`.
2. Abra o arquivo. O Windows mostra **"O Windows protegeu o computador"**.
3. Clique em **Mais informações** e depois em **Executar assim mesmo**.

O aviso aparece porque esta versão ainda não tem assinatura de código paga, não porque o arquivo
esteja danificado. Confira que você baixou pela página do convite antes de continuar.

A instalação é por usuário e leva menos de um minuto.

## 3. Abrir pela primeira vez

Abra o **Turno** pelo Menu Iniciar. Ele pede a sua conta e só depois prepara o computador — nada é
baixado antes disso.

1. Na tela de entrada, escolha **Entrar**. O navegador abre na página do Turno.
2. Entre com a mesma conta do convite. Quando terminar, volte ao Turno: ele continua sozinho.

Depois disso, a preparação acontece em cinco etapas:

| Etapa | O que acontece |
|---|---|
| **Verificando o software necessário** | Confere o Windows, a virtualização e o espaço. |
| **Baixando o Turno** | Baixa a versão dos serviços que combina com o app. |
| **Baixando as imagens** | Baixa as imagens dos serviços. É a etapa mais demorada. |
| **Salvando as configurações** | Escreve a configuração da instalação. |
| **Iniciando os serviços** | Sobe o banco e o servidor do Turno. |

No meio disso o Windows pode pedir para **reiniciar**, porque o Turno precisa ligar um recurso do
sistema. Salve o que estiver aberto, escolha **Reiniciar agora** e abra o Turno de novo. A preparação
continua de onde parou.

Quando terminar, a janela vira o Turno. Conecte a sua conta de IA em **Configurações** e comece a
conversar.

**Se aparecer um aviso sobre virtualização:** ela precisa estar ligada. Reinicie o computador, entre
nas configurações da placa-mãe (a tecla costuma ser F2, F10, F12 ou Delete) e ligue **Intel VT-x** ou
**AMD-V**.

## 4. Fechar, parar e sair

| O que você faz | O que acontece |
|---|---|
| **Fechar a janela** (o X, ou Alt+F4) | A janela some e o Turno continua rodando. Para voltar, clique no ícone ao lado do relógio e escolha **Mostrar janela**. |
| **Parar o Turno** (na tela de início) | Para os serviços e deixa o app aberto, com **Iniciar o Turno** para voltar. |
| **Encerrar tudo** (no menu do ícone ao lado do relógio) | Para os serviços e fecha o app. |

Sair da conta é outra coisa: clique no seu nome, no pé da barra lateral do Turno, e em **Sair**. O Turno volta à tela de
entrada e pede a conta de novo, mas não apaga nada — os serviços e os seus dados ficam como estão,
e **Entrar** abre o app já em execução.

## 5. Atualizar

Quando houver versão nova, aparece um cartão com **Atualizar** (ou **Atualizar e reiniciar**). Também
dá para procurar pelo menu do ícone ao lado do relógio, em **Verificar atualizações…**.

A atualização não mexe nos seus dados: conversas, contas de IA e configurações ficam. Antes de trocar
os serviços, o Turno guarda uma cópia do banco; se algo falhar no meio, ele volta a versão anterior
sozinho.

## 6. Desinstalar

Encerre o Turno (**Encerrar tudo**, no menu do ícone ao lado do relógio). Depois, em
**Configurações › Aplicativos › Aplicativos instalados**, procure **Turno**, clique nos três pontos e
escolha **Desinstalar**.

Isso remove o programa. **Os seus dados continuam no computador:** eles ficam dentro dos serviços que
o Turno instalou, não na pasta do programa.

### Apagar tudo, sem volta

> Isto apaga as conversas, os arquivos dos agentes, as contas de IA e as configurações. Não há como
> recuperar.

1. Encerre o Turno e confirme que não há ícone dele ao lado do relógio.
2. Apague a pasta `C:\Users\<seu-usuário>\Turno`.
3. No **PowerShell**, rode:

   ```powershell
   podman machine rm -f openbot
   ```

O comando apaga a máquina `openbot` inteira, com tudo o que está dentro dela — inclusive as imagens que
o Turno baixou. O Podman continua instalado. Se você usa o Podman para outra coisa, não rode.

## 7. Quando algo dá errado

A tela de erro mostra uma frase, um botão **Detalhes técnicos** com a saída do comando e um botão
**Copiar logs**. Use **Copiar logs** antes de pedir ajuda: é o que permite descobrir a causa.

Ao pedir ajuda, mande a frase que apareceu, o texto de **Detalhes técnicos** e os logs copiados,
junto com a versão do Windows (Configurações › Sistema › Sobre).

**Nunca mande a sua chave de IA, a sua senha ou o conteúdo das suas conversas.** Os logs ficam em
`%LOCALAPPDATA%\app.turno.desktop\logs\openbot-desktop.log`, e o Turno tira deles chaves, senhas e o
seu e-mail antes de copiar.

| O que você vê | O que fazer |
|---|---|
| A tela de entrada não consegue falar com o servidor | É falta de conexão, não senha errada. Confira a internet e escolha **Tentar de novo**. |
| A tela diz que a sua conta não tem acesso | Entre com o e-mail que recebeu o convite. Outra conta não abre. |
| O app não abre, e não há ícone ao lado do relógio | Abra pelo Menu Iniciar. Se não abrir, veja o Gerenciador de tarefas: se o Turno estiver lá, encerre e abra de novo. |
| A tela diz que a virtualização está desligada | Ligue a virtualização na placa-mãe, como na seção 3. |
| A preparação para numa etapa e não anda | Downloads grandes demoram. Se a barra não mudar por mais de 10 minutos, use **Copiar logs** e peça ajuda. |
| O Windows mostra "O Windows protegeu o computador" | **Mais informações** › **Executar assim mesmo**. É esperado nesta versão. |

## Onde ficam as coisas

- **O programa:** `%LOCALAPPDATA%\Turno`.
- **A configuração da instalação:** `C:\Users\<seu-usuário>\Turno`.
- **Os seus dados** (conversas, arquivos dos agentes, contas de IA): dentro dos serviços que o Turno
  instalou, numa máquina chamada `openbot`. **Não** ficam na pasta do programa.

Por isso desinstalar não apaga os seus dados, e apagar a pasta `Turno` sozinha também não.

## Para quem administra o computador

- O Turno instala o **Podman** no Windows, por um pacote `.msi` para o seu usuário, e liga os
  recursos **Windows Subsystem for Linux** e **Plataforma de Máquina Virtual** com `dism.exe`.
  Depois instala o WSL e o kernel dele com `wsl --install --no-distribution` e `wsl --update`. Tudo
  isso pede administrador uma vez e uma reinicialização.
- Dentro do WSL ele cria a máquina `openbot`, com **4 processadores, 6 GB de memória e 60 GB de
  disco**.
- O servidor do Turno responde em `127.0.0.1:3601` e a página em `127.0.0.1:3610`, só neste
  computador: outros computadores da rede não alcançam.
- A conta é do Turno, não do computador: sem ela o app não abre a página local. Depois de entrar uma
  vez, abre sem internet.
