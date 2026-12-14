# Do zero ao primeiro uso numa VPS

Este é o caminho inteiro, na ordem em que se faz: contratar, apontar o domínio, montar a imagem,
instalar, entrar, criar a primeira rotina e conectar o WhatsApp. Cada passo diz o que deve aparecer
quando deu certo. O guia longo, com backup e atualização, é o `docs/vps.md`; aqui é só o roteiro.

Nada aqui publica imagem: o build acontece na própria VPS e a imagem fica nela.

## 0. O que você precisa antes

- Uma conta no provedor (o servidor aprovado para a beta é o **Hetzner CX33**: 4 vCPU, 8 GB, 80 GB).
- Um domínio seu, com acesso ao DNS.
- O e-mail do primeiro administrador.
- Um telefone com WhatsApp, para o passo 6.

## 1. Contratar o servidor

No painel do provedor, crie o servidor com **Ubuntu 24.04**, 4 vCPU, 8 GB e 80 GB. Guarde o IP
público e a chave SSH.

Confira, já dentro dele:

```sh
free -m      # MemTotal perto de 8000 MB
df -h /      # pelo menos 60 GB livres
nproc        # 4
```

**Deu certo quando** os três números batem. Se a memória vier menor que 6 GB, veja o passo 5.1 antes
de seguir.

## 2. Apontar o domínio

No DNS, crie um registro **A** do domínio (por exemplo `turno.suaempresa.com`) para o IP do servidor.
Se o provedor der IPv6, crie também o **AAAA**.

```sh
dig +short turno.suaempresa.com
```

**Deu certo quando** o comando devolve o IP do servidor. O certificado do passo 4 depende disso: o
Let's Encrypt precisa alcançar o servidor pelo domínio.

## 3. Levar o código e montar a imagem

Na VPS, como root:

```sh
apt-get update && apt-get install -y git docker.io docker-compose-v2 docker-buildx
systemctl enable --now docker
git clone https://github.com/turnoagents/turno.git /root/turno
cd /root/turno
sudo bash scripts/vps-build-image.sh
```

`docker-buildx` é o plugin que o `docker build --progress=plain` usa. Sem ele, o Docker padrão do
Ubuntu cai no builder legado e o script agora detecta isso e monta sem o flag; com ele, o log sai
como no exemplo.

O script mede RAM e disco, recusa o build quando não cabe, e deixa a imagem `turno:local` no Docker
da máquina. Espere de **10 a 25 minutos** no CX33: a maior parte é baixar o Chromium e montar o
runtime Hermes.

**Deu certo quando** termina com `ok: turno:local is ready`. Se aparecer "cannot allocate memory":

```sh
fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

e rode o script de novo.

## 4. Instalar

```sh
cd /root/turno
sudo bash scripts/install-vps.sh \
  --domain turno.suaempresa.com \
  --email admin@suaempresa.com \
  --image turno:local
```

O instalador instala o Docker e o buildx se faltarem, gera os segredos em `/opt/turno/.env` (0600,
nunca impressos), sobe o Caddy com HTTPS, espera o contêiner ficar saudável e cria o administrador. A
senha inicial fica em `/opt/turno/admin-password`.

**Deu certo quando** as últimas linhas dizem que a instância está saudável e o endereço é
`https://turno.suaempresa.com`.

### Testar por IP, sem domínio

```sh
sudo bash scripts/install-vps.sh --no-domain --email admin@suaempresa.com --image turno:local
```

Para saber o IP, o instalador consulta **uma vez** `https://api.ipify.org` (a consulta pede o IPv4
que a internet vê). Com `--public-url`, essa consulta não acontece: o endereço informado é usado
direto. O instalador grava o endereço em `PUBLIC_URL`, `BETTER_AUTH_URL` e `TRUSTED_ORIGINS`; a
mensagem final diz qual `http://IP:PORTA` abrir. Se a detecção não servir (NAT, proxy), passe
`--public-url http://SEU_ENDERECO:PORTA`. Sem TLS, use só para ensaio: para pessoas de verdade,
`--domain`.

## 5. Entrar

Abra `https://turno.suaempresa.com`, entre com o e-mail do administrador e a senha de
`/opt/turno/admin-password`:

```sh
sudo cat /opt/turno/admin-password
```

**Deu certo quando** a tela inicial abre com o seu nome. Se aparecer **"Invalid origin"**, o
`TRUSTED_ORIGINS` do `/opt/turno/.env` não tem esse endereço — é exatamente o defeito que esta
entrega corrige; confira com:

```sh
sudo grep TRUSTED_ORIGINS /opt/turno/.env
```

### 5.1 Trocar o teto de memória, numa máquina maior

O padrão é `TURNO_MEMORY_LIMIT=3584m`, pensado para 4 GB. No CX33 (8 GB) dá para subir:

```sh
sudo sed -i 's/^TURNO_MEMORY_LIMIT=.*/TURNO_MEMORY_LIMIT=6g/' /opt/turno/.env
cd /opt/turno && sudo docker compose -p turno up -d
```

O teto não é reserva: é onde o navegador dos Bots começa a fechar abas ociosas em vez de o kernel
matar o contêiner — e, com ele, o banco.

## 6. Conectar o WhatsApp

Em **Canais › WhatsApp**, escaneie o QR com o telefone que vai atender (WhatsApp › Aparelhos
conectados › Conectar aparelho). O pareamento é de uso único e tem prazo; se vencer, gere outro.

**Deu certo quando** o canal aparece conectado e uma mensagem enviada para o número chega na aba de
conversas do app. O envio real de mensagens para clientes fica desligado até o CEO autorizar.

## 7. Criar a primeira rotina

Em **Rotinas › Nova rotina**, dê um nome, escolha o horário e escreva o que ela faz, por exemplo:
"toda manhã às 8h, resuma as conversas não lidas e me mande no chat". Salve e use **Testar** uma vez.

O instalador já deixa dois cron jobs no host: o sweep das rotinas a cada 15 minutos
(`fire-routines.ts`) e o culling de anexos uma vez por hora. Sem eles a tela avisa “As rotinas não
estão rodando”; com eles, a rotina dispara sozinha no horário, mesmo sem ninguém com o app aberto.
Confira com `sudo tail -f /var/log/turno-routines.log`.

**Deu certo quando** a rotina aparece na lista como ativa, a execução de teste deixa o resultado no
chat e, no horário escolhido, uma execução automática aparece no histórico (ou no log acima).

## 8. Conferir que está de pé

```sh
curl -fsS https://turno.suaempresa.com/health && echo ok
sudo docker compose -p turno --project-directory /opt/turno ps
sudo docker stats --no-stream turno-turno-1
```

**Deu certo quando** o `health` responde, os três serviços aparecem `running`/`healthy` e o consumo
fica bem abaixo do teto (a instância ociosa com o Postgres embarcado mede cerca de 700 MiB).

## Se algo der errado

| sintoma | onde olhar |
|---|---|
| login recusado com "Invalid origin" | `TRUSTED_ORIGINS` no `/opt/turno/.env` |
| o contêiner reinicia sozinho | `sudo docker compose -p turno --project-directory /opt/turno logs --tail=80 turno` |
| certificado não sai | DNS ainda não aponta para o servidor; `sudo docker compose -p turno --project-directory /opt/turno logs caddy` |
| build morre por memória | passo 3: swap, ou monte a imagem fora e use `--image-tar` |
| a instância não responde | `sudo docker compose -p turno --project-directory /opt/turno ps` e o `health` acima |

O guia completo, com backup, atualização e limites, é o [docs/vps.md](vps.md).
