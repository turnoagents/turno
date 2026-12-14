# Turno no servidor do próprio usuário (VPS)

Este guia deixa uma instância do Turno rodando numa VPS Ubuntu, com o app, a API, o navegador dos
Bots, o runtime Hermes e o PostgreSQL dentro de um contêiner, e o Caddy na frente com HTTPS
automático. É o formato de um servidor só: os Bots compartilham o mesmo computador e o mesmo
navegador, como no modo de um contêiner do produto. Para um computador por Bot, veja o supervisor
no `docker-compose.yml` da raiz; ele não faz parte desta instalação.

> **Primeira vez?** O `docs/vps-primeiro-uso.md` é o roteiro curto, do servidor contratado ao
> primeiro login, com uma rotina e o WhatsApp. Este arquivo é a referência completa.

## Requisitos

- Ubuntu 22.04 ou 24.04, 2 vCPU, 4 GB de RAM e 40 GB de disco (a imagem com o Chromium e o Hermes
  ocupa vários GB; os perfis e os arquivos dos Bots crescem com o uso).
- Portas 22, 80 e 443 livres. A 80 é usada pelo desafio do Let's Encrypt e pelo redirecionamento
  para HTTPS.
- Um domínio com registro A (e AAAA, se houver IPv6) apontando para o IP da VPS **antes** da
  primeira visita, para o Caddy emitir o certificado.
- A imagem Turno. Este repositório não publica imagem em registro; construa e transfira a sua, ou
  use uma referência de registro que você controle.

## 1.1 Quanta memória o contêiner pode usar

O instalador escreve `TURNO_MEMORY_LIMIT` no `.env` (padrão `3584m`) e o compose aplica esse valor
como teto do contêiner do Turno. O teto não é uma reserva: é o ponto em que o navegador dos Bots
começa a fechar as abas ociosas em vez de o kernel matar o contêiner — e, com ele, o PostgreSQL que
vive dentro.

Numa VPS de 4 GB, `3584m` deixa cerca de meio giga para o kernel e para o Caddy. Numa máquina maior,
suba o valor no `.env` (`TURNO_MEMORY_LIMIT=6g`) e rode o instalador de novo; ele preserva o que já
está no arquivo. O mínimo prático é 2 GB: abaixo disso a API, um navegador e o banco não cabem
juntos.

## 1. Construir e levar a imagem

**Na própria VPS, sem publicar nada:** o `scripts/vps-build-image.sh` monta a imagem ali, mede RAM e
disco antes de começar e deixa `turno:local` no Docker da máquina. É o caminho do servidor de 8 GB
(o CX33 da beta):

```sh
cd /root/turno
sudo bash scripts/vps-build-image.sh
```

Numa máquina com Docker e o código, o caminho manual é o de sempre:

```sh
docker build -t turno:local .
docker save turno:local | gzip -1 > turno-image.tar.gz
scp turno-image.tar.gz root@SEU_SERVIDOR:/root/
```

O build precisa de mais memória do que a instância em si: o passo que monta o app segura o grafo
inteiro de módulos (cerca de 20 mil) num processo só. Ele roda com Node e um teto de heap de 3 GB,
justamente para caber num Docker pequeno — medido em 3,1 GiB de pico, e ele monta com o Docker
limitado a 3,5 GB. Se o build for interrompido com "cannot allocate memory", acrescente swap na VPS
(`fallocate -l 4G /swapfile`, `mkswap`, `swapon`, e a linha no `/etc/fstab`), libere memória do
Docker Desktop, ou monte a imagem numa máquina maior; a imagem pronta não precisa disso para rodar.

Na VPS, o próprio instalador carrega o tar com `--image-tar` (ou faça à mão:
`gunzip -c /root/turno-image.tar.gz | docker load`).

A imagem já contém o runtime Hermes fixado (fonte `3b42157858`, MIT) em
`/opt/turno/hermes-runtime`, o pacote `examples/empresa` e o pt-BR como padrão. Não é preciso
instalar Python, Hermes ou o pacote da empresa na VPS.

## 2. Instalar

Copie para a VPS o instalador e os arquivos que ele usa (ou clone o repositório):

```sh
scp -r scripts deploy root@SEU_SERVIDOR:/root/turno/
```

E rode:

```sh
sudo bash /root/turno/scripts/install-vps.sh \
  --domain turno.suaempresa.com \
  --email admin@suaempresa.com \
  --image turno:local \
  --image-tar /root/turno-image.tar.gz
```

Sem os argumentos, o instalador pergunta o domínio e o e-mail. Ele é idempotente: rodar de novo
preserva os segredos do `.env`, a senha do administrador e os volumes; só reescreve a configuração
e recria o que mudou.

### Teste local, sem domínio

```sh
sudo bash /root/turno/scripts/install-vps.sh \
  --no-domain --http-port 8080 \
  --email admin@suaempresa.com \
  --image turno:local \
  --image-tar /root/turno-image.tar.gz
```

Nesse modo não há TLS nem Caddy configurado para um domínio: o Caddy serve HTTP na porta 80 do
contêiner, publicada em `8080` no host. Serve para provar a instalação; não use na internet.

## O que o instalador faz

1. instala o Docker Community Edition quando não há um daemon respondendo (em VPS com systemd usa
   `systemctl`; num contêiner descartável inicia o `dockerd` direto);
2. valida o domínio e o e-mail;
3. gera `BETTER_AUTH_SECRET` e `KEY_ENCRYPTION_KEY` e grava `/opt/turno/.env` com modo `0600`,
   sem imprimir os valores;
4. grava `/opt/turno/admin-password` com modo `0600`, também sem imprimir;
5. copia `deploy/vps/docker-compose.yml` e gera o `Caddyfile` (domínio com HTTPS automático, ou
   `:80` no modo de teste);
6. sobe `turno` e `caddy` com `docker compose -p turno`, espera o healthcheck;
7. cria o primeiro administrador com `scripts/seed-user.ts`, lendo a senha do arquivo por stdin
   (nunca por argumento);
8. mostra o endereço final e o caminho do arquivo da senha.

O papel de administrador é concedido pelo `INITIAL_ADMIN_EMAILS` no primeiro login, o mesmo caminho
de qualquer pessoa. O `seed-user` só cria a conta e a senha.

## 3. Primeiro acesso

```sh
sudo cat /opt/turno/admin-password
```

Abra `https://turno.suaempresa.com` (ou `http://localhost:8080` no modo de teste), entre com o
e-mail informado e a senha do arquivo. O arquivo continua `0600`; para trocar a senha, gere outra,
grave no arquivo e rode o instalador de novo (ele reaplica a senha no mesmo usuário):

```sh
sudo sh -c 'openssl rand -base64 24 | tr -d "\n" > /opt/turno/admin-password'
sudo bash /root/turno/scripts/install-vps.sh --domain turno.suaempresa.com --email admin@suaempresa.com
sudo cat /opt/turno/admin-password
```

## 4. Backup

O script faz um `pg_dump` consistente do banco embutido e empacota os volumes de arquivos dos Bots,
perfis de navegador e certificados do Caddy. Os arquivos ficam em `/opt/turno/backups`, com modo
`0600`, e a retenção padrão é de 14 dias.

```sh
sudo /opt/turno/vps-backup.sh
sudo TURNO_BACKUP_DAYS=30 /opt/turno/vps-backup.sh
```

Agende no cron (o log não recebe segredo):

```cron
15 3 * * * /opt/turno/vps-backup.sh >> /var/log/turno-backup.log 2>&1
```

O que cada arquivo é:

- `postgres-<data>.dump`: `pg_dump --format=custom`, restaurável com `pg_restore`;
- `turno-workspace-<data>.tar.gz`: `/workspace`, os arquivos dos Bots;
- `turno-profiles-<data>.tar.gz`: `/profiles`, os perfis de navegador (logins preservados);
- `caddy-data-<data>.tar.gz` e `caddy-config-<data>.tar.gz`: certificados e configuração do Caddy
  (sem os instaladores da beta, pasta `turno-beta`: publique de novo com
  `scripts/publish-desktop-beta.sh`);
- `SHA256SUMS-<data>`: confira com `sha256sum -c SHA256SUMS-<data>`.

### Restaurar

Numa instância recém-instalada e vazia (mesmo domínio e mesmas portas), com o tráfego parado.
**Não use `pg_restore --clean` direto num banco que já migrou:** ele não remove tabelas/colunas de
uma versão mais nova e pode deixar um schema misturado. O banco é recriado antes do restore:

```sh
sudo docker compose -p turno --project-directory /opt/turno stop caddy turno

# O banco vive no volume turno_turno-data. Um Postgres temporário usa o mesmo cluster, sem a API.
sudo docker run -d --name turno-restore-pg \
  -v turno_turno-data:/var/lib/postgresql \
  -e PGDATA=/var/lib/postgresql/data \
  pgvector/pgvector:pg16
for i in $(seq 1 30); do
  sudo docker exec -u postgres turno-restore-pg pg_isready -q && break
  sleep 1
done

# Banco novo, do zero: some com as migrações/colunas da versão que falhou.
sudo docker exec -u postgres turno-restore-pg sh -c '
  PGPASSWORD=$(cat /var/lib/postgresql/pgpassword); export PGPASSWORD
  psql -h 127.0.0.1 -U openbot -d postgres -v ON_ERROR_STOP=1 \
    -c "DROP DATABASE IF EXISTS openbot WITH (FORCE); CREATE DATABASE openbot OWNER openbot"
  psql -h 127.0.0.1 -U openbot -d openbot -v ON_ERROR_STOP=1 \
    -c "CREATE EXTENSION IF NOT EXISTS vector"
'
sudo docker exec -i -u postgres turno-restore-pg sh -c '
  PGPASSWORD=$(cat /var/lib/postgresql/pgpassword); export PGPASSWORD
  exec pg_restore --exit-on-error --no-owner --no-privileges \
    -h 127.0.0.1 -U openbot -d openbot
' < /opt/turno/backups/postgres-AAAA.dump
sudo docker rm -f turno-restore-pg

# volumes (confira os nomes antes com: docker volume ls | grep turno; troque turno:local pela
# imagem instalada, se for outra)
sudo docker run --rm -v turno_turno-workspace:/data -v /opt/turno/backups:/backup:ro \
  turno:local sh -c 'rm -rf /data/* && tar xzf /backup/turno-workspace-AAAA.tar.gz -C /data'
sudo docker run --rm -v turno_turno-profiles:/data -v /opt/turno/backups:/backup:ro \
  turno:local sh -c 'rm -rf /data/* && tar xzf /backup/turno-profiles-AAAA.tar.gz -C /data'
sudo docker compose -p turno --project-directory /opt/turno up -d
```

O `rm -rf /data/*` apaga o conteúdo atual do volume; faça um backup de segurança antes. O banco é
recriado antes do `pg_restore`, então as migrações/colunas de uma versão mais nova não sobrevivem ao
restore. O teste da beta.10→beta.11 em `2026-11-28/ensaio-beta11-nexus/volta-pos-migracao/` prova
esse caminho (dump pré-upgrade → 145 migrações, coluna #504 ausente, contagens iguais).

## 5. Atualizar

```sh
# imagem publicada ou em um registro seu
sudo /opt/turno/vps-update.sh

# imagem carregada com docker load
sudo /opt/turno/vps-update.sh --local
```

O script faz um backup antes (use `--no-backup` para pular), baixa a imagem quando não é `--local`,
recria o contêiner, espera o healthcheck e, se a imagem nova não ficar saudável, volta para a
imagem anterior, guardada como `turno:previous`. As migrações rodam dentro da imagem antes da API.
Uma migração destrutiva não é desfeita pelo rollback: por isso o backup vem primeiro.

## 6. Trocar de HTTP para HTTPS

Um servidor instalado com `--no-domain` pode ganhar TLS sem comprar domínio: um nome `sslip.io`
resolve para o próprio IP (`159-69-3-21.sslip.io` → `203.0.113.10`). O instalador é re-executável:
ele lê o `.env` existente, mantém os segredos e a senha, e reescreve o Caddyfile no modo domínio.

```sh
sudo bash scripts/install-vps.sh --dir /opt/turno \
  --domain 159-69-3-21.sslip.io --http-port 80 --https-port 443 \
  --image turno:local
```

As portas 80 e 443 precisam estar abertas no firewall do provedor; a porta antiga (8080) deixa de ser
publicada. O Caddy pede o certificado ao Let's Encrypt sozinho e passa a redirecionar HTTP para
HTTPS. Para manter o nome antigo servindo durante a troca, acrescente `--alt-domain <nome-antigo>`:
ele entra no mesmo site do Caddy e em `TRUSTED_ORIGINS`, e o `publicUrl` continua o novo.

Confira:

```sh
curl -I https://159-69-3-21.sslip.io/health
curl -sS -o /dev/null -w '%{http_code}\n' http://159-69-3-21.sslip.io/
```

Se o GitHub estiver ligado, o app OAuth do GitHub precisa do novo callback
`https://<nome>/api/identity/github/callback` (veja `docs/configuration.md`); isso é um passo de quem
administra a conta do GitHub.

## 7. Rotinas e anexos abandonados

O contêiner único não agenda nada sozinho. O sweep de rotinas precisa de um cron externo:

```cron
*/15 * * * * docker compose -p turno --project-directory /opt/turno exec -T turno sh -c 'cd /app/server && export DATABASE_URL="$(cat /run/s6/container_environment/DATABASE_URL)" && export WORKER_SHARED_SECRET="$(cat /run/s6/container_environment/WORKER_SHARED_SECRET)" && SERVER_INTERNAL_URL=http://127.0.0.1:3001 bun scripts/fire-routines.ts' >> /var/log/turno-routines.log 2>&1
```

O `DATABASE_URL` e o `WORKER_SHARED_SECRET` vivem no ambiente do s6 dentro do contêiner, não no
`docker compose exec`; por isso o comando os lê de `/run/s6/container_environment`, como o seed do
administrador faz. Para limpar anexos não enviados com mais de 24 horas, uma vez por hora:

```cron
17 * * * * docker compose -p turno --project-directory /opt/turno exec -T turno sh -c 'cd /app/server && export DATABASE_URL="$(cat /run/s6/container_environment/DATABASE_URL)" && bun scripts/cull-staged-attachments.ts 24' >> /var/log/turno-attachments.log 2>&1
```

## 8. Problemas comuns

**O instalador para em “o Docker não respondeu”.** Veja `/var/log/turno-dockerd.log` (modo sem
systemd) ou `systemctl status docker`. Em VPS, confirme que o sistema é Ubuntu 22.04/24.04 e que a
saída para `download.docker.com` funciona.

**O Caddy não emite o certificado.** Confira o DNS (`dig +short turno.suaempresa.com`), as portas
80/443 no firewall e o log: `docker compose -p turno --project-directory /opt/turno logs -f caddy`.
Let's Encrypt limita tentativas; espere alguns minutos depois de corrigir o DNS.

**O contêiner não fica saudável.** `docker compose -p turno --project-directory /opt/turno logs
--tail=120 turno`. As causas mais comuns são volume do Postgres montado no lugar errado (tem de ser
`/var/lib/postgresql`, não `/var/lib/postgresql/data`), falta de espaço e uma migração que falhou.

**Esqueci a senha do administrador.** O arquivo está em `/opt/turno/admin-password`. Para trocar,
siga a seção 3; o `seed-user` reaplica a senha no mesmo e-mail.

**Quero mudar o domínio.** Rode o instalador com `--domain novo.exemplo.com --email ...`; o `.env`
e o `Caddyfile` são reescritos e o Caddy passa a emitir para o novo nome. O antigo deixa de ser
atendido.

**Disco cheio.** `docker system df` e `du -sh /opt/turno/backups`; ajuste a retenção
(`TURNO_BACKUP_DAYS`) e limpe imagens antigas com `docker image prune`. Não apague o volume
`turno_turno-data`.

**A imagem anterior e o build.** O `vps-build-image.sh` guarda a imagem em uso como
`turno:previous` antes de construir a nova. Se o disco estiver abaixo do mínimo do build e a
imagem anterior ainda existir, o script remove `turno:previous` **antes** do build; a imagem em uso
continua intocada e vira o `turno:previous` novo quando o update termina. A partir daí, o rollback
para um commit anterior ao que está em uso é o backup do banco em `/opt/turno/backups` mais a
reconstrução da imagem daquele commit. Volumes, o banco e os backups não entram nessa limpeza.

## 9. Limites e segurança

- Um contêiner, um computador compartilhado: os Bots dividem arquivos e sessão de navegador. Isso
  serve para um time que confia nos próprios Bots; não é isolamento entre clientes.
- Sem provedor de e-mail configurado, o convite mostra o link no diálogo e nada é enviado. Para
  enviar, configure `RESEND_API_KEY` e o remetente no `.env`.
- O `.env` e o `admin-password` são `0600`. Não os copie para o repositório nem para uma mensagem.
  Os logs do instalador, do backup e do update não imprimem segredo.
- Firewall: publique só 22, 80 e 443. O PostgreSQL e o navegador dos Bots não são publicados.
- O backup contém o banco inteiro e os perfis de navegador; trate-o como dado sensível.
