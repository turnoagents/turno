# Central do Turno (#302) — sinalização, pareamento e cota de TURN

Serviço standalone do central: sinalização WebRTC (salas), pareamento por código e a cota de TURN.
A conta é a **mesma do app**: o servidor de conta emite um token curto atrás do login real; o central
só verifica a assinatura. Não há bearer fixo, sessão paralela nem senha no central.

O caminho direto do WebRTC não depende do TURN; a cota de 50 GB/dia é aplicada quando ele existir.

## 1. O que ele faz

- Lê as linhas `peer usage` do log do coturn e soma `rb + sb` por **aparelho** e **dia UTC**.
- O `POST /v1/turn/credentials` confere a cota **antes** de assinar a credencial; em 50 GB devolve
  `429` com `code: "turn_daily_limit"`, `message`, `retryAt`, `usedBytes` e `limitBytes`.
- O dia vira às **00:00 UTC**; a próxima credencial depois disso passa. Não há reset manual.
- O evento é deduplicado por SHA-256 da linha: reingestão, restart e replay do log não contam duas
  vezes.
- O coletor roda no central, lendo o arquivo do coturn montado read-only; um sidecar também pode
  mandar lotes para `/internal/turn/usage`.

## 2. Aviso no app (contrato para a Prisma)

Quando a credencial é recusada, a resposta é:

```json
{
  "ok": false,
  "status": 429,
  "code": "turn_daily_limit",
  "message": "O limite diário de 50 GB do TURN foi atingido neste aparelho. A ligação direta continua; o TURN volta a funcionar em 28/11, 00:00 (UTC).",
  "retryAt": "2026-11-28T00:00:00.000Z",
  "usedBytes": 50000000000,
  "limitBytes": 50000000000
}
```

A PWA deve:

1. **continuar tentando o caminho direto** — a cota é do TURN, não da conexão;
2. mostrar a frase do `message` num aviso persistente, com o horário do `retryAt`;
3. não pedir credencial nova em loop; tentar de novo depois do `retryAt` (ou quando o app voltar);
4. se o direto também falhar, dizer “Mac offline ou limite diário do TURN atingido” — nunca uma
   falha silenciosa.

## 3. Como rodar

```bash
cd central
ACCOUNT_SIGNING_SECRET="<o BETTER_AUTH_SECRET do servidor de conta>" \
CENTRAL_SIGNALING_ORIGIN="https://app.turnoagents.com" \
TURN_SHARED_SECRET="$(openssl rand -base64 48)" \
TURN_COLLECTOR_SECRET="$(openssl rand -base64 32)" \
CENTRAL_TURN_DB=./turn-usage.sqlite \
CENTRAL_COMPUTERS_DB=./computers.sqlite \
TURN_LOG_PATH=/var/log/turno/turn.log \
bun src/index.ts
```

- `CENTRAL_TURN_PORT` (padrão 3200); `CENTRAL_TURN_DB` (padrão `./turn-usage.sqlite`).
- `TURN_LOG_PATH` é opcional; sem ele, use o sidecar que faz POST em `/internal/turn/usage`.
- O token da conta é o mesmo em toda parte; não há bearer fixo. O papel (`computer`/`phone`) e os
  ids (`computerId`/`deviceId`) vêm assinados no token, e o `hello`/as rotas têm de bater com eles.
- `TURN_SHARED_SECRET` é o mesmo `static-auth-secret` do coturn; nunca vai ao app.
- `TURN_COLLECTOR_SECRET` autentica o ingest interno.
- O volume `turno-turn-logs` é criado pelo compose do coturn (na entrega `302-nexus/turn/`). Suba-o
  uma vez, ou `docker volume create turno-turn-logs`, antes de `docker compose -f
  docker-compose.central.yml up -d`; rode o comando de dentro de `central/`.

## 4. Rotas

| rota | autenticação | o que faz |
|---|---|---|
| `POST /v1/computers` | Bearer de **computador** | registra `{name, publicKeyJwk}`; o `computerId` vem do token |
| `GET /v1/computers` | Bearer da conta | a lista da pessoa com `computerId`, nome e chave pública |
| `WS /v1/signal?token=…` | token da conta no upgrade | sala `(accountId, computerId)`, relay offer/answer/candidate; papel do token tem de bater com o `hello` |
| `POST /v1/turn/credentials` | Bearer da conta | credencial para o `deviceId`/`computerId` assinado; ou 429 de cota |
| `GET /v1/turn/usage` | idem | `usedBytes`, `limitBytes`, `exhausted`, `retryAt` |
| `POST /internal/turn/usage` | `X-Turn-Collector-Secret` | ingere linhas do coturn |
| `GET /health` | pública | `{ok:true}` |

O `POST /internal/turn/usage` aceita `application/json` `{lines:[...]}` ou texto com uma linha por
linha; limite de 2 MiB por lote.

## 4a. Rodar local, sem o servidor de conta

Para a prova fim a fim no mesmo Wi-Fi não é preciso subir a conta nem passar pelo login: o
`dev.sh` sobe o central em `127.0.0.1:3200` com um segredo de desenvolvimento e cunha os tokens
**direto pelo `shared/signaling-token.ts`**. É o mesmo token assinado que o servidor de conta
emitiria; a diferença é que aqui não há sessão e, portanto, a trava de 2FA da #476 não aparece.

```bash
./central/dev.sh start             # terminal 1: http://127.0.0.1:3200, health em /health
./central/dev.sh token computer    # dev-mac; imprime só o token (vale 120 s)
./central/dev.sh token phone       # dev-phone
./central/dev.sh token-json phone  # token + papel + id + conta + expiresAt
./central/dev.sh env               # exporta SIGNALING_URL e HTTP_BASE para o outro terminal
```

- O segredo padrão é `dev-302-signaling-secret-not-for-production`; `ACCOUNT_SIGNING_SECRET`
  sobrescreve nos dois lados (suba o `start` e cunhe com o mesmo valor).
- A conta padrão é `dev-account`; `DEV_ACCOUNT_ID` troca. O banco fica em
  `central/.dev-computers.sqlite` e é ignorado pelo git.
- O token de computador serve para `POST /v1/computers`; o de celular, para `GET /v1/computers` e
  para o WebSocket. O `hello` do celular leva `{role:"phone", deviceId, computerId}`; o do
  computador, `{role:"computer", computerId}` — o id tem de bater com o token.
- Para forçar o caminho de erro de limite, `TURN_SHARED_SECRET` e `CENTRAL_TURN_DB` podem ser
  apontados para os do teste; sem coturn, `/v1/turn/credentials` só assina.

## 4b. Cliente de sinalização (para a Prisma)

1. **Token:** `POST /api/connect/signaling-token` no **servidor de conta** (mesma origem do PWA),
   com o cookie de sessão do PWA e `{role:"phone", deviceId}`. O conector do Mac pede
   `{role:"computer"}` com o header `X-Turno-Computer-Token` (o token de computador registrado na
   conta); o servidor confere o dono antes de emitir. Resposta:
   `{ token, expiresAt, signalingUrl }`; `cache-control: no-store`.
2. **Computador:** com o Bearer de computador, registra a chave pública em
   `POST <httpBase>/v1/computers` `{name, publicKeyJwk}` (P-256; o `computerId` vem no token). A
   resposta é `{computerId, name, registeredAt}`; o corpo não devolve a chave.
3. **Celular:** logado, lê `GET <httpBase>/v1/computers` com o Bearer de phone e recebe
   `{computers:[{computerId,name,publicKeyJwk,registeredAt,updatedAt}]}`. No primeiro contato fixa a
   chave por `computerId` (TOFU); se ela mudar, mostra “computador mudou de identidade” e não conecta.
4. **WebSocket:** abre `signalingUrl?token=<encodeURIComponent(token)>`; manda
   `{"v":1,"type":"hello","id":"…","body":{"role":"phone","deviceId":"…","computerId":"…"}}`.
   Recebe `hello` com `peer`, `sessionId`, `iceServers:[]`. Depois relaya `offer`/`answer`/
   `candidate` com `body` de SDP/ICE e recebe `peer-joined`/`peer-left`. `bye` fecha; mensagens até
   64 KiB e 30/s.
5. **Computador:** o Mac faz o mesmo `hello` com `role:"computer"` e o `computerId` assinado no
   token; o PWA é o oferente. Um token de celular tentando `role:"computer"` é recusado (4403).
6. **Aprovação:** o primeiro `auth` de um `deviceId` desconhecido fica pendente **no backend do
   computador**; o app mostra “iPhone de Fulano quer acessar seu Turno — Permitir / Recusar” e só
   emite a credencial no `auth-ok` depois do Permitir. Recusado/expirado em 10 min fecha. O central
   não aprova, não vê a credencial e não guarda o segredo do aparelho.
7. **Token expirado:** o WS já aberto continua; para uma nova conexão/chamada, peça outro token ao
   servidor de conta. A revogação do aparelho no Mac fecha o DataChannel; o central não vê o
   conteúdo.

## 5. Coturn

O log de produção vai para um arquivo compartilhado, não para `stdout`:

```conf
log-file=/var/log/turno/turn.log
simple-log
```

O compose do coturn monta `turno-turn-logs:/var/log/turno`; o central monta o mesmo volume
read-only. A linha que o coletor entende é a do coturn:

```
session …: peer usage: realm=<turnoagents.com>, username=<1795777830:phone-1>, rp=3, rb=300, sp=3, sb=300
```

O `username` é `<expiry>:<deviceId>`; o `deviceId` não tem espaço nem `:` (o emissor recusa). O
`rb+sb` conta os dois sentidos do relay.

## 6. Precisão do limite

O limite é aplicado na **emissão**. Uma credencial já emitida vive 10 min e o coturn limita 8 Mbit/s
por sessão; o coletor roda a cada segundo. A sobrepassagem máxima é o tráfego entre duas leituras
do log mais a sessão em curso — não é zero, e está declarado. Para fechar mais, reduza o TTL ou o
intervalo; o limite de 50 GB não é uma promessa de byte exato.

## 7. Testes

```bash
cd central
bun test
# 22 pass: token da conta (papel/ids assinados), códigos (hash, conta, expiração, uso único,
#           5 tentativas), salas (relay, substituição, 60 s, 64 KiB, papel do token), cota/TURN
#           e coletor.
```

No servidor de conta, `bun test tests/connect-signaling.test.ts` cobre o token emitido atrás do
login real, o papel `phone`, o computador exigindo o token de computador e a ausência de 2FA
recusando a emissão (4 pass).

O teste vermelho principal: enche um aparelho até 50 GB, o `POST /v1/turn/credentials` responde 429
com `turn_daily_limit`; outro aparelho continua recebendo; no dia UTC seguinte o primeiro volta a
receber. O caminho direto não é tocado pelo serviço.

## 8. O que ainda não existe

- A UI do aviso (Prisma); o contrato da resposta está na seção 2.
- O deploy no Hetzner e o certificado do TURN; o compose do coturn e o DNS/cert estão na entrega
  `Shared/turno/entregas/2026-11-27/302-nexus/turn/`, não neste pacote.
- O iPhone real e o teste de retomada; a sinalização tem testes de sala, não de WebKit.
