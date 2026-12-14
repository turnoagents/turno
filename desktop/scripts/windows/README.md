# Windows beta — build e bateria na VM

Kit fixo para montar o instalador Windows de uma beta e rodar a bateria numa VM Azure, sem
recomeçar do zero a cada rodada. Foi extraído das rodadas #591 (beta.13 e beta.15) e #613.

## Pré-requisitos (Mac)

- `cargo-xwin`, alvo `x86_64-pc-windows-msvc`, Docker Desktop e NSIS 3.08 (o script cria a imagem
  `turno-nsis:3.08` a partir do cache do Tauri).
- `az` autenticado na assinatura da TURNO-BETA, com acesso ao resource group `TURNO-BETA` e ao
  storage `turnobetabuild26111`.
- Pelo menos 15 GB livres. O build do desktop ocupa ~2 GB; o da imagem do servidor, ~4 GB.
- `node`/`bun` no worktree com `node_modules` ligado (o script não mexe em dependências).

## Comandos

```sh
# 1. Instalador (na worktree da beta)
desktop/scripts/windows/build-installer.sh \
  --worktree ../plataforma-agentes-wt/vertice-613-b15 \
  --version 1.1.0-beta.15 \
  --out /tmp/beta15

# 2. VM: sobe, arma autologon, instala, roda a bateria e desaloca sempre
export AZ_RG=TURNO-BETA AZ_VM=turno-win11 AZ_STORAGE=turnobetabuild26111
export BETA_VERSION=1.1.0-beta.15
desktop/scripts/windows/azure-vm.sh up
desktop/scripts/windows/azure-vm.sh run
desktop/scripts/windows/azure-vm.sh down   # idempotente; o run já desaloca no trap
```

`up` confere o auto-shutdown do ARM, sobe a VM e prepara a sessão `turnotest`. `run` envia o
instalador e os scripts ao blob, executa `prep-vm.ps1` e `bateria.mjs` na VM, baixa as evidências e
**desaloca a VM mesmo em falha** (trap + conferência de `PowerState/deallocated`). `down` é a saída
manual.

## Regra 0d (obrigatória)

`bateria.mjs` começa lendo a versão do app e a do servidor **antes** de qualquer teste:

- app: `(Get-Item %LOCALAPPDATA%\Turno\Turno.exe).VersionInfo.FileVersion`;
- servidor: `podman inspect -f '{{.Config.Image}}' turno-desktop-server-1` e
  `podman exec turno-desktop-server-1 printenv OPENBOT_BUILD_VERSION OPENBOT_BUILD_COMMIT`.

Se as versões não forem iguais, o relatório sai com `verdict: invalid`, nenhum item é testado e o
processo termina com código 2. Foi assim que a rodada de 01/12 parou: desktop `1.1.0-beta.15`
contra servidor `1.1.0-beta.10`/`1.1.0-beta.14`.

## O que o script ainda não faz sozinho

- Restaurar/remover o acesso da conta de teste no central. Isso é decisão do Atlas; o kit usa a
  conta já ativa e **não** mexe nela. O `cleanup` só apaga a cópia local das credenciais.
- Publicar a imagem do servidor da beta. O `bateria.mjs` para se ela não existir; não tenta
  construir nem trocar a base por conta própria (regra 0d).
- Os passos de subagente, rotina e memória estão declarados no relatório como **não testados** com
  o motivo, até o roteiro fechado do #591 para eles.
