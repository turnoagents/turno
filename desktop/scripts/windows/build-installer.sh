#!/usr/bin/env bash
# Monta o instalador Windows (NSIS) de uma worktree, sem assinatura.
#
# Uso:
#   build-installer.sh --worktree DIR [--version 1.1.0-beta.15] [--out DIR]
#
# O `tauri build` compila o Turno.exe com cargo-xwin. O NSIS que vem no Tauri 3.13 aborta neste
# Mac com std::bad_alloc; o script empacota o installer.nsi gerado à mão com NSIS 3.08 num
# container linux/amd64, o mesmo caminho da beta.13. Não roda `cargo fmt`.
set -euo pipefail

WORKTREE=""
VERSION=""
OUT=""

die() { printf 'erro: %s\n' "$*" >&2; exit 1; }
say() { printf '==> %s\n' "$*"; }

while (($#)); do
  case "$1" in
    --worktree) WORKTREE="${2:-}"; shift 2 ;;
    --version)  VERSION="${2:-}"; shift 2 ;;
    --out)      OUT="${2:-}"; shift 2 ;;
    -h|--help)  sed -n '2,12p' "$0"; exit 0 ;;
    *) die "argumento desconhecido: $1" ;;
  esac
done

[[ -n "$WORKTREE" ]] || die "passe --worktree"
WORKTREE="$(cd "$WORKTREE" && pwd)"
[[ -f "$WORKTREE/desktop/src-tauri/tauri.conf.json" ]] || die "$WORKTREE não parece a worktree do desktop"

if [[ -z "$VERSION" ]]; then
  VERSION="$(node -p "require('$WORKTREE/package.json').version" 2>/dev/null || true)"
fi
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || die "versão inválida: '$VERSION'"
[[ -n "$OUT" ]] || OUT="$(mktemp -d "${TMPDIR:-/tmp}/turno-win-${VERSION}.XXXXXX")"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"

free_gb="$(df -Pk "$WORKTREE" | awk 'NR==2 {printf "%d", $4/1024/1024}')"
(( free_gb >= 15 )) || die "só ${free_gb} GB livres; o mínimo é 15 GB (não apague nada fora da worktree)"

for tool in docker cargo; do
  command -v "$tool" >/dev/null || die "$tool não está no PATH"
done
[[ -x "$WORKTREE/desktop/node_modules/.bin/tauri" ]] || die "falta desktop/node_modules/.bin/tauri (bun install na worktree)"
docker info >/dev/null 2>&1 || die "Docker Desktop não está respondendo"

say "build $VERSION em $WORKTREE"
(
  cd "$WORKTREE/desktop"
  ./node_modules/.bin/tauri build \
    --target x86_64-pc-windows-msvc \
    --runner cargo-xwin \
    --config src-tauri/tauri.windows-unsigned.conf.json \
    --config '{"bundle":{"createUpdaterArtifacts":false}}' \
    --bundles nsis \
    -- --locked
) || true

EXE="$WORKTREE/desktop/src-tauri/target/x86_64-pc-windows-msvc/release/Turno.exe"
[[ -f "$EXE" ]] || die "o Turno.exe não foi gerado; veja o erro do tauri acima"

NSI="$WORKTREE/desktop/src-tauri/target/x86_64-pc-windows-msvc/release/nsis/x64/installer.nsi"
[[ -f "$NSI" ]] || die "falta o installer.nsi gerado pelo Tauri"

# O makensis do Tauri falha com std::bad_alloc neste Mac. Usa NSIS 3.08 num Debian 12, com os
# plugins/stubs do cache do Tauri. A imagem só é construída uma vez.
if ! docker image inspect turno-nsis:3.08 >/dev/null 2>&1; then
  say "criando turno-nsis:3.08"
  CTX="$(mktemp -d "${TMPDIR:-/tmp}/nsis-context.XXXXXX")"
  cp -R "$HOME/Library/Caches/tauri/NSIS/Plugins" "$CTX/"
  cp -R "$HOME/Library/Caches/tauri/NSIS/Stubs" "$CTX/"
  cat > "$CTX/Dockerfile" <<'DOCKER'
FROM debian:12-slim
RUN apt-get update && apt-get install -y nsis && rm -rf /var/lib/apt/lists/*
COPY Plugins /usr/share/nsis/Plugins
COPY Stubs   /usr/share/nsis/Stubs
DOCKER
  docker build -t turno-nsis:3.08 "$CTX" >/dev/null
  rm -rf "$CTX"
fi

SETUP="$OUT/Turno_${VERSION}_x64-setup.exe"
say "empacotando $SETUP"
python3 - "$NSI" "$SETUP" <<'PY'
import sys
nsi, out = sys.argv[1], sys.argv[2]
raw = open(nsi, "rb").read()
text = raw.decode("utf-8-sig")
needle = '!define OUTFILE "nsis-output.exe"'
if needle not in text:
    # O Tauri já pode ter apontado o OUTFILE para o bundle; respeita o caminho dele.
    import re
    if not re.search(r'^!define OUTFILE\s+".*"\s*$', text, re.M):
        raise SystemExit("installer.nsi sem OUTFILE")
else:
    text = text.replace(needle, f'!define OUTFILE "{out}"', 1)
open(nsi, "w", encoding="utf-8-sig").write(text)
PY

docker run --rm -v "$WORKTREE:$WORKTREE" -v "$OUT:$OUT" -w "$(dirname "$NSI")" turno-nsis:3.08 \
  makensis -V2 -NOCD -INPUTCHARSET UTF8 "$(basename "$NSI")"

[[ -f "$SETUP" ]] || die "o NSIS não gerou $SETUP"
file "$SETUP" | grep -q 'Nullsoft Installer' || die "o arquivo não é um instalador NSIS"
if codesign -dv "$SETUP" >/dev/null 2>&1; then
  die "o instalador saiu assinado; esta receita é a sem assinatura"
fi

bytes="$(stat -f%z "$SETUP")"
hash="$(shasum -a 256 "$SETUP" | awk '{print $1}')"
printf '\ninstalador=%s\nbytes=%s\nsha256=%s\n' "$SETUP" "$bytes" "$hash"
printf '%s  %s\n' "$hash" "$(basename "$SETUP")" > "$OUT/SHA256SUMS"
