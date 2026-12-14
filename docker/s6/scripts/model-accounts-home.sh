#!/command/with-contenv sh
# The API's writable directories live on the persistent /opt/data volume. A volume created before
# the image knew them is root-owned; the API runs as apiuser (1002) and cannot create its per-person
# homes or the Claude/Grok account folders there. Install the roots once per start, as root, and
# leave the contents themselves alone. The Dockerfile has the same lines for a brand-new volume,
# where Docker copies the image's directory ownership in. /opt/data itself stays root's because the
# optional Hermes gateway runs as pwuser.
#
# MIGRAÇÃO DE DONO, UMA VEZ POR START (#395, opção a). Um volume que veio de uma instalação da
# v1.0.1 é do `openbot` (1001), e o processo da API desta imagem é `apiuser` (1002): sem esta
# passada ele não lê o `config.yaml` nem os homes por conta, e a tela de IA responde 502. Aqui está
# o único lugar em que esse dono muda.
#
# AS PERMISSÕES SÃO AS DA PRODUÇÃO, e não há nada para o grupo 1001: `model-accounts/` e
# `profiles/` ficam 0700 do `apiuser`, e cada `auth.json` e `config.yaml` 0600. O `pwuser` — o
# usuário do computer, onde rodam o terminal e o navegador dos robôs — continua SEM ler credencial
# nenhuma, como na produção. Abrir o grupo aqui daria a ele as assinaturas de IA de todo mundo.
#
# A VOLTA É DO `upgrade.rs` (opção a, `desktop/src-tauri/src/upgrade.rs`): antes de subir a v1.0.1,
# ele devolve estes mesmos diretórios para 1001:1001. Este script não sabe de nada disso, e não
# precisa: ele roda a cada start da imagem nova.
set -eu

install -d -m 0755 -o root -g root /opt/data
install -d -m 0700 -o apiuser -g apiuser /opt/data/model-accounts
install -d -m 0700 -o apiuser -g apiuser /opt/data/profiles

# O DONO DO `/opt/data` INTEIRO, que o `install -d` acima só faz nas duas raízes. A API escreve o
# `config.yaml` do Hermes na raiz (`ensureDefaultConfig`, com `home` sendo `HERMES_PROFILES_HOME`) e
# precisa criar o `.tmp` ao lado dele; sem a raiz, é o `EACCES: /opt/data/config.yaml.tmp` que a
# tela de IA mostra como 502. O `pwuser` continua sem ler credencial: o `chown` é para `apiuser`, e
# não há grupo 1001 em lugar nenhum.
#
# AS PERMISSÕES SÃO AS DA PRODUÇÃO: diretórios 0700 e os arquivos de credencial 0600. O `install -d`
# acima já deixa as duas raízes em 0700.
chown -R apiuser:apiuser /opt/data 2>/dev/null || true
find /opt/data -type d -exec chmod 0700 {} + 2>/dev/null || true
find /opt/data -type f \
  \( -name 'auth.json' -o -name 'config.yaml' -o -name '*.env' -o -name 'profile.yaml' \) \
  -exec chmod 0600 {} + 2>/dev/null || true
