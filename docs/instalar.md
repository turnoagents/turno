# Instalar o Turno

O Turno roda no seu computador. Escolha o seu sistema e siga um dos caminhos.

## Mac (Apple silicon)

Abra o **Terminal** (Aplicativos › Utilitários) e cole:

```sh
curl -fsSL https://github.com/turnoagents/releases/releases/latest/download/install.sh | sh
```

O que acontece: ele baixa a última versão, confere o arquivo contra o que a versão publica, instala
em **Aplicativos** e abre o Turno. Se o arquivo baixado não for o que a versão publica, ele para antes
de instalar qualquer coisa.

### Se o macOS disser que não pode abrir

Esta versão ainda não é notarizada pela Apple, então o macOS mostra um aviso na primeira abertura.
Isso não quer dizer que o arquivo está danificado: quer dizer que a Apple não verificou quem
publicou. Confira sempre que você baixou da página oficial.

1. Abra **Ajustes do Sistema** › **Privacidade e Segurança**.
2. Role até a mensagem sobre o **Turno** e clique em **Abrir mesmo assim**.
3. Confirme em **Abrir**.

Você faz isso uma vez. Depois o app abre normalmente.

### Caminho manual

Se preferir não usar o Terminal:

1. Na página de releases, baixe o `.app` empacotado da última versão.
2. Abra o arquivo e arraste o **Turno** para a pasta **Aplicativos**.
3. Na primeira abertura, siga o mesmo caminho de **Abrir mesmo assim** acima.

## Windows

Abra o **PowerShell** (Menu Iniciar › digite "PowerShell") e cole:

```powershell
irm https://github.com/turnoagents/releases/releases/latest/download/install.ps1 | iex
```

O que acontece: ele baixa o instalador, confere o arquivo contra o que a versão publica e executa a
instalação. Se o arquivo baixado não for o que a versão publica, ele para antes de executar.

### Se o Windows disser "O Windows protegeu o computador"

Esta versão ainda não tem assinatura de código paga, então o SmartScreen mostra esse aviso na
primeira vez. Não quer dizer que o arquivo está danificado: quer dizer que a Microsoft não verificou
quem publicou. Confira sempre que você baixou da página oficial.

1. Na janela do aviso, clique em **Mais informações**.
2. Clique em **Executar assim mesmo**.
3. A instalação continua.

### Caminho manual

1. Baixe o instalador `.exe` da última versão na página de releases.
2. Execute o arquivo e siga as telas.
3. Se o SmartScreen aparecer, siga o mesmo caminho de **Mais informações** › **Executar assim mesmo**.

## Depois de instalar

Na primeira abertura o Turno prepara o seu computador: confere o que ele precisa, instala o motor de
contêiner e baixa os serviços. Isso leva alguns minutos e só acontece uma vez. O próprio app mostra o
progresso.

Se algo parar no meio, o Turno diz o que aconteceu e oferece **Copiar logs** — use esse botão antes de
pedir ajuda.

## O que ainda não existe

- **Atualização automática:** nesta beta, uma versão nova é instalada rodando o mesmo comando de novo.
- **Assinatura paga da Apple e da Microsoft:** por isso os avisos acima. A versão de Mac é assinada
  localmente (ad-hoc) e a de Windows não é assinada.
- **Mac Intel:** a beta publica só a versão para Apple silicon; num Mac Intel o comando avisa e não instala nada.
