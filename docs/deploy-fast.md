# Deploy rápido no CAX11 (#289)

**Decisão:** a publicação normal usa a **via rápida**: o `app/dist` é construído na estação
(~30 s), o resto da imagem é montado **no próprio CAX11** como uma camada sobre a imagem que já
está rodando, e o `vps-update.sh --local` publica. Medido no deploy `a88220cc2`: **~1,5 min de
ponta a ponta** (30 s do app + upload + 3,8 s do build da imagem + 29 s do update). O build
completo (`server/Dockerfile`) fica para quando mudar dependência, Dockerfile, base ou runtime.

## Por que não o build completo em cada publicação

| | Via rápida (CAX11) | Build completo no CAX11 | GitHub Actions ARM |
|---|---|---|---|
| Onde monta | CAX11, `FROM turno:base` (achatada) | CAX11, `server/Dockerfile` | runner `ubuntu-24.04-arm` |
| Tempo medido | **1,5 min** | não medido; o Mac levou 30–60 min e o builder caiu 2× | estimado 10–20 min com cache; não medido |
| Custo | ~0 | 2 vCPU/4 GB ocupados; risco de OOM com o app no ar | minutos ARM + GHCR; precisa de login/segredo |
| Risco | deriva se um arquivo ou dependência ficar fora do bundle | alto no CAX11 de 4 GB | depende de runner/rede/registro privado |
| Quando usar | todo deploy sem dependência nova | mudança de `Dockerfile`, `bun.lock`, base ou Hermes | alternativa quando o CAX11 estiver ocupado |

O build completo no CAX11 não foi escolhido: a máquina tem 4 GB e o app em produção; o próprio
build do Mac (10 vCPU, 5 GB no Docker) chegou a 1,65–3,2 GiB só de tarefas e caiu duas vezes por
builder. O Actions ARM é a saída de longo prazo, mas exige um registro privado e credencial de
pull no servidor — trabalho separado.

## Runbook

### 1. Na estação, no commit que vai publicar

```bash
cd Shared/plataforma-agentes
git rev-parse HEAD
bun run --cwd app build          # ~30 s
```

### 2. Montar o bundle (sem segredos)

```bash
TAG=$(git rev-parse --short HEAD)
STAGE=$(mktemp -d)
mkdir -p "$STAGE/app" "$STAGE/server" "$STAGE/agent-computer" \
  "$STAGE/docker/s6/s6-rc.d/computer"
cp -R app/dist "$STAGE/app/dist"
cp -R server/src server/scripts server/drizzle "$STAGE/server/"
cp server/package.json "$STAGE/server/"
cp -R agent-computer/src "$STAGE/agent-computer/src"
cp -R shared "$STAGE/shared"
rsync -a --exclude node_modules toolkit "$STAGE/"   # o Dockerfile copia toolkit/
cp docker/s6/s6-rc.d/computer/run "$STAGE/docker/s6/s6-rc.d/computer/run"
# Só quando houver dependência nova: um node_modules plano em "$STAGE/overlay".
tar czf "/tmp/deploy-$TAG.tar.gz" -C "$STAGE" .
scp "/tmp/deploy-$TAG.tar.gz" root@203.0.113.10:/root/
```

O bundle não leva `.env`, chave, token nem o link do convite.

### 3. No CAX11

O script fica em `/opt/turno/vps-fast-deploy.sh` (cópia de `deploy/vps/vps-fast-deploy.sh`).

```bash
sudo /opt/turno/vps-fast-deploy.sh \
  --bundle /root/deploy-$TAG.tar.gz \
  --tag "$TAG" \
  --commit "$(git rev-parse HEAD 2>/dev/null || echo "$TAG")"
# confere o smoke e a imagem turno:$TAG, sem publicar

sudo /opt/turno/vps-fast-deploy.sh \
  --bundle /root/deploy-$TAG.tar.gz \
  --tag "$TAG" --commit "<sha completo>" --publish
```

`--publish` guarda a imagem em uso como `turno:previous`, roda o backup do `vps-update.sh` e
recria o contêiner. O rollback é:

```bash
sudo TURNO_IMAGE=turno:previous /opt/turno/vps-update.sh --local
```

### A base estável (`turno:base`) e o limite de camadas (#385)

A via rápida copiava sobre `turno:local` — a imagem que ela mesma acabou de publicar — então cada
deploy somava as suas camadas às do anterior. No deploy 485 o kernel recusou o `docker build` com
`mount options is too long`.

- O deploy usa **`turno:base`** por padrão: a mesma imagem achatada (`FROM scratch` + um `COPY` de
  `/`), em uma camada. `--base turno:local` continua existindo para reproduzir um deploy antigo.
- `/opt/turno/vps-base-image.sh --ensure` cria ou renova a base. Ela é renovada **só** quando
  `turno:local` passa de 100 camadas (`TURNO_BASE_RENEW_AFTER`); o `--flatten` força agora.
- O achatamento copia ENV, WORKDIR, USER, EXPOSE, ENTRYPOINT, CMD e HEALTHCHECK da imagem de
  origem e **confere** cada um depois do build (o conjunto de ENV é comparado pelo SHA-256 do JSON).
  Divergiu, o script falha antes de qualquer publicação.
- O smoke recusa a imagem nova acima de **120 camadas** (`TURNO_MAX_LAYERS`) antes do `--publish`.
- O build completo remove `turno:base`; o deploy rápido seguinte recria a base a partir da imagem
  nova. A limpeza pós-publicação mantém `turno:local`, `turno:previous` e `turno:base`.

### Retenção dos backups

O `vps-backup.sh` aplica as duas regras, nesta ordem: arquivos com mais de `TURNO_BACKUP_DAYS`
(14) dias, como antes, e depois a **retenção por conjunto** (`vps-backup-retention.sh --apply`),
que mantém os 14 conjuntos mais recentes (`TURNO_BACKUP_KEEP`), o primeiro de cada dia e de cada
semana, e tudo o que é de hoje. Um conjunto é o `.dump` mais os `.tar.gz` e o `SHA256SUMS` do
mesmo horário: os cinco saem juntos ou nenhum sai.

```bash
# O que seria removido, sem remover nada:
sudo /opt/turno/vps-backup-retention.sh --dry-run
```

### 4. Conferir

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://app.turnoagents.com/health
curl -sS -o /dev/null -w '%{http_code}\n' 'https://app.turnoagents.com/bots?tab=ready'
curl -sS -o /dev/null -w '%{http_code}\n' https://app.turnoagents.com/internal/
docker exec turno-turno-1 printenv OPENBOT_BUILD_VERSION OPENBOT_BUILD_COMMIT
docker stats --no-stream turno-turno-1
```

## Regras de segurança da via rápida

- **Dependência nova:** coloque os pacotes planos em `overlay/` e passe `--allow-deps`; se não
  houver certeza, use o build completo. O `web-push` entrou assim (808 KB, import testado).
- **Migração nova:** `server/drizzle` vai no bundle; o serviço `migrate` roda antes da API.
- **Arquivo removido:** a via rápida só copia; um arquivo apagado no commit continua na imagem.
  Se o diff tiver remoções em `server/src`, `server/scripts`, `agent-computer/src` ou
  `server/drizzle`, use o build completo.
- **Não publique com o Sentinel no meio de um roteiro** sem combinar; o update derruba a sessão
  por ~30 s.
- O bundle e `/opt/turno/build/<tag>` são temporários; apague depois.

## Medição do a882 (via rápida, já usada)

| Etapa | Tempo |
|---|---:|
| `bun run --cwd app build` no Mac | 30 s |
| tar + upload do bundle (14 MB) | ~20 s |
| `docker build` no CAX11 (camada sobre a c85c) | 3,8 s |
| `vps-update.sh --local` (backup + recreate + migrations) | 29 s |
| **Total** | **~1,5 min** |

Fonte: `Shared/turno/entregas/2026-11-17/deploy-a882-vertice/` (`build-delta.txt`,
`update.txt`, `downtime.log`). O build completo no Mac não é comparável: 30–60 min e duas quedas
do builder; o build completo no CAX11 não foi tentado por risco de OOM.
