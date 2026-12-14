#!/bin/sh
# Install the latest Turno on this Mac.
#
#   curl -fsSL https://github.com/turnoagents/releases/releases/latest/download/install.sh | sh
#
# What it does, in order, and nothing else:
#   1. reads the latest release's `latest.json`;
#   2. downloads the Apple-silicon `.app` archive named there;
#   3. checks its SHA-256 against the one in that file, and stops before touching anything if they
#      differ;
#   4. unpacks it, checks that what it found is Turno.app and not some other bundle, and installs it
#      into /Applications (or ~/Applications when /Applications is not writable) so that a failure
#      never leaves the person without the copy they already had;
#   5. removes the quarantine flag the browser would have set, and opens it.
#
# An administrator is decided once, before anything is touched, and the same prefix is used for the
# copy, the removal and the move. Nothing is written outside this script's own temporary directory
# until the hash has matched. Messages are in Portuguese, which is the language the product speaks to
# the person installing it.
set -eu

RELEASE_REPOSITORY="${TURNO_RELEASE_REPOSITORY:-turnoagents/releases}"
LATEST_URL="${TURNO_LATEST_URL:-https://github.com/$RELEASE_REPOSITORY/releases/latest/download/latest.json}"

say() { printf '%s\n' "$*"; }
fail() { printf '\n%s\n' "$*" >&2; exit 1; }

need() {
  command -v "$1" >/dev/null 2>&1 || fail "Falta o programa '$1' neste Mac. Instale-o e rode de novo."
}
need curl
need shasum
need tar

say "Baixando a última versão do Turno…"

work="$(mktemp -d "${TMPDIR:-/tmp}/turno-install.XXXXXX")"
cleanup() { rm -rf "$work"; }
trap cleanup EXIT INT TERM

feed="$work/latest.json"
curl -fsSL --retry 3 --retry-delay 2 "$LATEST_URL" -o "$feed" \
  || fail "Não consegui ler a lista de versões em $LATEST_URL. Confira a conexão com a internet e tente de novo."

# The feed names a URL and a SHA-256 per platform. `darwin-aarch64` is the Apple-silicon build; an
# Intel Mac gets the same file only if the release published one, and is told plainly when it did not.
machine="$(uname -m)"
# `TURNO_TEST_ARCH` exists so the test can exercise the branch for a Mac this one is not. It is read
# only when set, and a real person never sets it.
if [ -n "${TURNO_TEST_ARCH:-}" ]; then machine="$TURNO_TEST_ARCH"; fi
if [ "$machine" = "arm64" ]; then
  platform="darwin-aarch64"
elif [ "$machine" = "x86_64" ]; then
  platform="darwin-x86_64"
else
  fail "Este Mac é '$machine', que o Turno não publica. Abra a página de download para ver as opções."
fi

# Parsed with a tiny JSON reader rather than jq, so the script needs nothing the Mac does not ship.
read_field() {
  # read_field <platform> <field>: the value of platforms.<platform>.<field> in the feed.
  /usr/bin/python3 - "$feed" "$1" "$2" <<'PY'
import json, sys
path, platform, field = sys.argv[1:4]
try:
    with open(path, encoding="utf-8") as handle:
        feed = json.load(handle)
except Exception as error:
    print("", end="")
    sys.exit(0)
entry = (feed.get("platforms") or {}).get(platform) or {}
value = entry.get(field) or ""
print(value, end="")
PY
}

url="$(read_field "$platform" url)"
want="$(read_field "$platform" sha256)"
version="$(/usr/bin/python3 - "$feed" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf-8") as handle:
    print(json.load(handle).get("version", ""), end="")
PY
)"

[ -n "$url" ] || fail "A última versão não tem build para '$platform'. Abra a página de download para ver as opções."
if [ -z "$want" ]; then
  fail "A lista de versões não traz o SHA-256 do arquivo, e sem ele não dá para conferir o download. Baixe pela página de download e confira o arquivo à mão."
fi

say "Versão $version. Baixando o app…"
archive="$work/Turno.app.tar.gz"
curl -fsSL --retry 3 --retry-delay 2 "$url" -o "$archive" \
  || fail "Não consegui baixar o app de $url. Confira a conexão e tente de novo."

got="$(shasum -a 256 "$archive" | awk '{print $1}')"
if [ "$got" != "$want" ]; then
  fail "O arquivo baixado não é o que a versão publica (SHA-256 diferente). Nada foi instalado.
  esperado: $want
  recebido: $got
Tente de novo; se repetir, avise a equipe do Turno antes de abrir qualquer coisa."
fi
say "O arquivo confere com a versão publicada."

mkdir -p "$work/unpack"
tar -xzf "$archive" -C "$work/unpack" || fail "O arquivo baixado não abre como app. Nada foi instalado."
app="$(find "$work/unpack" -maxdepth 2 -name '*.app' -type d | head -n 1)"
[ -n "$app" ] || fail "O arquivo baixado não tem um app dentro. Nada foi instalado."

# THE DOWNLOAD MUST BE TURNO, AND THE NAME IS CHECKED, NOT ASSUMED. The archive comes from a URL in the
# feed; a bundle inside it called anything else is not the product this script installs, and moving it
# into /Applications would put an unknown app where the person expects Turno.
name="$(basename "$app")"
if [ "$name" != "Turno.app" ]; then
  fail "O arquivo baixado não é o Turno. Nada foi instalado."
fi

# `TURNO_TEST_APPLICATIONS_DIR` is for the test, and it is read only when set: it keeps a rehearsal
# from writing into the real /Applications, which is a mistake this script made once.
target_dir="${TURNO_TEST_APPLICATIONS_DIR:-/Applications}"
if [ -z "${TURNO_TEST_APPLICATIONS_DIR:-}" ] && [ ! -w "$target_dir" ]; then
  if [ -d "$HOME/Applications" ] || mkdir -p "$HOME/Applications" 2>/dev/null; then
    target_dir="$HOME/Applications"
  else
    fail "Não consegui escrever em /Applications nem em ~/Applications. Nada foi instalado."
  fi
fi
target="$target_dir/$name"

# THE ADMINISTRATOR IS DECIDED HERE, ONCE, BEFORE ANYTHING IS TOUCHED. /Applications/Turno.app may
# belong to root while the folder itself is writable, and the first write that needs root used to be
# the removal in the middle of the install: `set -e` killed the script with no message, and the person
# was left with a half-installed app. Ask the directory and the bundle that is already there, now, and
# carry the answer (`$as`) into every write below.
as=""
if [ -n "${TURNO_TEST_APPLICATIONS_DIR:-}" ]; then
  # The test's own folder is the person's: never ask root for it, and never consult sudo.
  as=""
elif [ ! -w "$target_dir" ] || { [ -e "$target" ] && [ ! -w "$target" ]; }; then
  say "Vou precisar da senha de administrador para instalar em $target_dir."
  as="sudo"
  # Fail here, plainly, if the person cannot or will not authenticate — not three steps later.
  if ! sudo -v; then
    fail "Sem a permissão de administrador não dá para instalar em $target_dir. Nada foi alterado."
  fi
fi

if [ -e "$target" ]; then
  say "Já existe um $name em $target_dir. Ele será substituído por esta versão."
fi

# THE NEW COPY IS BUILT BESIDE THE OLD ONE AND SWAPPED IN, SO A FAILED COPY COSTS NOTHING. An earlier
# version removed `$target` first and copied after: when `ditto` failed the person had no Turno at all
# and the message still said nothing had changed. `ditto` also merges into an existing folder, which is
# how a bundle ended up with one build's Info.plist and another's binary; copying to a fresh name and
# moving it into place avoids both.
staged="$target_dir/.$name.novo-$$"
# A leftover from a run that was killed: whatever is in the way of this name is not a person's app.
$as rm -rf "$staged" 2>/dev/null || true
# `TURNO_TEST_DITTO` exists so the test can make the copy fail and prove the old app survives. It is
# read only when set, and a real person never sets it.
ditto="${TURNO_TEST_DITTO:-/usr/bin/ditto}"
if ! $as "$ditto" "$app" "$staged" 2>/dev/null; then
  $as rm -rf "$staged" 2>/dev/null || true
  fail "Não consegui copiar o app para $target_dir. Nada foi alterado; o Turno que já estava lá continua igual."
fi

# The swap: the old one goes and the staged copy takes its place, both inside the same folder, so the
# window in which no Turno exists is a single `mv` and not a copy of a whole bundle.
if ! { $as rm -rf "$target" && $as mv "$staged" "$target"; }; then
  $as rm -rf "$staged" 2>/dev/null || true
  fail "Não consegui pôr a nova versão no lugar em $target_dir. O Turno que já estava lá pode ter sido removido — confira $target_dir antes de abrir."
fi

# The archive came from the internet, so the unpacked bundle carries no quarantine of its own; a
# browser download would, and macOS would then refuse the first launch. Removing it here is what the
# manual path does with "Abrir mesmo assim".
$as xattr -dr com.apple.quarantine "$target" 2>/dev/null || true

say "Instalado em $target."
say "O Turno não é notarizado nesta versão. Se o macOS disser que não pode abrir, abra Ajustes do Sistema › Privacidade e Segurança e escolha \"Abrir mesmo assim\"."
open "$target" 2>/dev/null || true
say "Pronto."
