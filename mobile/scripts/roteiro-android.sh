#!/bin/bash
# roteiro-android.sh — o fluxo do APK no emulador, de ponta a ponta e repetível (#281).
#
# O que faz, em ordem:
#   1. instala o APK no emulador;
#   2. abre o app e conecta digitando o endereço do Turno;
#   3. entra com e-mail e senha (ou para aqui, sem credenciais);
#   4. captura a tela inicial, Agentes, uma conversa, Aprovações e Precisa de você;
#   5. repete cada captura no tema claro e no escuro.
#
# As credenciais vêm SÓ do ambiente e nunca são escritas em arquivo:
#   TURNO_TEST_EMAIL=... TURNO_TEST_PASSWORD=... mobile/scripts/roteiro-android.sh
#
# Variáveis:
#   TURNO_APK       APK a instalar (padrão: mobile/android/app/build/outputs/apk/release/app-release.apk)
#   TURNO_SERIAL    emulador (padrão: emulator-5554)
#   TURNO_ADDRESS   endereço do Turno (padrão: https://app.turnoagents.com)
#   TURNO_SHOTS     pasta das capturas (padrão: ./capturas-auto)
#   TURNO_RESET=1   limpa os dados do app antes (para repetir a primeira tela)
#
# Sem TURNO_TEST_EMAIL/TURNO_TEST_PASSWORD o roteiro captura a conexão e o login e para no passo 3
# com uma mensagem clara; ele não falha, porque a falta da conta é esperada.
set -euo pipefail

SERIAL="${TURNO_SERIAL:-emulator-5554}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APK="${TURNO_APK:-$ROOT/android/app/build/outputs/apk/release/app-release.apk}"
ADDRESS="${TURNO_ADDRESS:-https://app.turnoagents.com}"
SHOTS="${TURNO_SHOTS:-$PWD/capturas-auto}"
ANDROID_HOME="${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}"
ADB="${TURNO_ADB:-$ANDROID_HOME/platform-tools/adb}"
UI="$ROOT/scripts/ui-dump.py"
TMP="$(mktemp -t turno-ui-XXXXXX)"
package="app.turno.mobile"
trap 'rm -f "$TMP"' EXIT

say() { printf '%s\n' "$*"; }
fail() {
  shot "99-falha-$(date +%H%M%S)" >/dev/null 2>&1 || true
  say "ERRO: $*" >&2
  exit 1
}

[ -x "$ADB" ] || fail "adb não encontrado em $ADB; defina TURNO_ADB"
[ -f "$APK" ] || fail "APK não encontrado em $APK; defina TURNO_APK"
[ -f "$UI" ] || fail "helper não encontrado em $UI"
mkdir -p "$SHOTS"

dump() {
  "$ADB" -s "$SERIAL" shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
  "$ADB" -s "$SERIAL" pull /sdcard/ui.xml "$TMP" >/dev/null 2>&1 || true
}

has() {
  dump
  [ "$(python3 "$UI" has "$1" "$TMP")" = "1" ]
}

wait_text() {
  local pattern="$1" end=$((SECONDS + ${2:-20}))
  while [ "$SECONDS" -lt "$end" ]; do
    has "$pattern" && return 0
    sleep 0.5
  done
  return 1
}

tap_text() {
  local pattern="$1" i coords
  for i in 1 2 3 4 5 6; do
    dump
    if coords=$(python3 "$UI" tap "$pattern" "$TMP"); then
      # shellcheck disable=SC2086
      "$ADB" -s "$SERIAL" shell input tap $coords
      return 0
    fi
    sleep 0.5
  done
  return 1
}

tap_first_link() {
  local exclude="$1" i coords
  for i in 1 2 3; do
    dump
    if coords=$(python3 "$UI" tap-link "$exclude" "$TMP"); then
      # shellcheck disable=SC2086
      "$ADB" -s "$SERIAL" shell input tap $coords
      return 0
    fi
    sleep 0.5
  done
  return 1
}

input_text() {
  # `%s` é como o `input text` representa espaço; nada é ecoado.
  local value="$1"
  "$ADB" -s "$SERIAL" shell input text "$(printf '%s' "$value" | sed 's/ /%s/g')"
}

input_text_slow() {
  # Em pedaços: uma rajada longa perde o fim do texto em campos com teclado próprio (e-mail).
  local value="$1" i
  for ((i = 0; i < ${#value}; i += 6)); do
    input_text "${value:i:6}"
    sleep 0.15
  done
}

clear_field() {
  "$ADB" -s "$SERIAL" shell input keyevent 123 >/dev/null 2>&1 || true
  # shellcheck disable=SC2046
  "$ADB" -s "$SERIAL" shell input keyevent $(printf '67 %.0s' {1..60}) >/dev/null 2>&1 || true
}

hide_keyboard() { "$ADB" -s "$SERIAL" shell input keyevent 111 >/dev/null 2>&1 || true; }

set_theme() {
  "$ADB" -s "$SERIAL" shell cmd uimode night "$1" >/dev/null 2>&1 || true
  sleep 1.2
}

shot() {
  "$ADB" -s "$SERIAL" exec-out screencap -p > "$SHOTS/$1.png"
  [ -s "$SHOTS/$1.png" ] || return 1
}

capture_pair() {
  set_theme no
  shot "$1-claro"
  set_theme yes
  shot "$1-escuro"
  set_theme no
}

# O emulador às vezes sobe com o Wi-Fi virtual desligado ou sem conectar no AP AndroidWifi; sem
# rede ativa o app não alcança o Turno. Num aparelho real já há rede e isto não faz nada.
ensure_network() {
  local i
  for i in $(seq 1 40); do
    if "$ADB" -s "$SERIAL" shell dumpsys connectivity 2>/dev/null | grep -qE "Active default network: [0-9]"; then
      return 0
    fi
    if [ $((i % 5)) -eq 1 ]; then
      "$ADB" -s "$SERIAL" shell cmd wifi set-wifi-enabled enabled >/dev/null 2>&1 || true
      "$ADB" -s "$SERIAL" shell cmd wifi connect-network AndroidWifi open >/dev/null 2>&1 || true
    fi
    sleep 1
  done
  return 1
}

back_home() {
  local i
  for i in 1 2 3 4; do
    has "^(Conversas|Conversations)$" && return 0
    "$ADB" -s "$SERIAL" shell input keyevent 4 >/dev/null 2>&1 || true
    sleep 0.8
  done
  return 1
}

summarize() {
  say "Capturas em: $SHOTS"
  local file
  for file in "$SHOTS"/*.png; do
    [ -e "$file" ] && say "  $(basename "$file")"
  done
}

say "== #281 roteiro Android =="
say "Emulador: $SERIAL | APK: $APK"
"$ADB" -s "$SERIAL" get-state >/dev/null 2>&1 || fail "emulador $SERIAL não está conectado"
ensure_network || fail "o emulador não tem rede ativa; confira o Wi-Fi (AndroidWifi)"
"$ADB" -s "$SERIAL" shell settings put global window_animation_scale 0 >/dev/null 2>&1 || true
"$ADB" -s "$SERIAL" shell settings put global transition_animation_scale 0 >/dev/null 2>&1 || true
"$ADB" -s "$SERIAL" shell settings put global animator_duration_scale 0 >/dev/null 2>&1 || true

if [ "${TURNO_RESET:-0}" = "1" ]; then
  say "Limpando os dados do app para repetir a primeira tela."
  "$ADB" -s "$SERIAL" shell pm clear "$package" >/dev/null 2>&1 || true
fi

say "Instalando o APK..."
"$ADB" -s "$SERIAL" install -r "$APK" >/dev/null 2>&1 || fail "adb install falhou"
"$ADB" -s "$SERIAL" shell am force-stop "$package" >/dev/null 2>&1 || true
"$ADB" -s "$SERIAL" shell am start -n "$package/.MainActivity" >/dev/null 2>&1 || fail "o app não abriu"
sleep 3

wait_text "Conecte o seu Turno|Connect your Turno|Entre no Turno|Sign in to Turno|Conversas|Conversations" 20 \
  || fail "o app não chegou a uma tela conhecida"

if has "Conecte o seu Turno|Connect your Turno"; then
  capture_pair 01-bemvindo
  tap_text "^Digitar o endereço$|^Type the address$" || fail "não achei 'Digitar o endereço'"
  wait_text "Endereço do computador|Computer address" 10 || fail "a tela do endereço não abriu"
fi

if has "Endereço do computador|Computer address"; then
  tap_text "Endereço do computador|Computer address" || fail "não achei o campo do endereço"
  input_text "$ADDRESS"
  # O `input text` manda o texto em rajada; fechar o teclado cedo demais corta o fim do endereço.
  sleep 1.5
  if ! has "$ADDRESS"; then
    say "O endereço chegou incompleto; limpando o campo e digitando de novo."
    "$ADB" -s "$SERIAL" shell input keyevent 123 >/dev/null 2>&1 || true
    # shellcheck disable=SC2046
    "$ADB" -s "$SERIAL" shell input keyevent $(printf '67 %.0s' {1..60}) >/dev/null 2>&1 || true
    input_text "$ADDRESS"
    sleep 1.5
  fi
  has "$ADDRESS" || fail "o endereço não entrou completo no campo"
  hide_keyboard
  sleep 0.8
  capture_pair 02-endereco
  tap_text "^Conectar$|^Connect$" || fail "não achei o botão Conectar"
  say "Conectando a $ADDRESS..."
fi

if ! wait_text "Entre no Turno|Sign in to Turno" 25; then
  fail "a conexão não chegou à tela de login; veja 99-falha-*.png"
fi
capture_pair 03-login

if [ -z "${TURNO_TEST_EMAIL:-}" ] || [ -z "${TURNO_TEST_PASSWORD:-}" ]; then
  say "PARADO NO PASSO 3: sem TURNO_TEST_EMAIL e TURNO_TEST_PASSWORD."
  say "Defina as duas variáveis de ambiente para entrar e seguir para Agentes, conversa, Aprovações e Precisa de você."
  summarize
  exit 0
fi

say "Entrando com a conta de teste..."
tap_text "^E-mail$|^Email$" || fail "não achei o campo de e-mail"
clear_field
input_text_slow "$TURNO_TEST_EMAIL"
sleep 1
if ! has "$TURNO_TEST_EMAIL"; then
  say "O e-mail chegou incompleto; limpando e digitando de novo."
  clear_field
  input_text_slow "$TURNO_TEST_EMAIL"
  sleep 1
fi
has "$TURNO_TEST_EMAIL" || fail "o e-mail não entrou completo no campo"
hide_keyboard
sleep 0.5
tap_text "^Senha$|^Password$" || fail "não achei o campo de senha"
clear_field
input_text_slow "$TURNO_TEST_PASSWORD"
sleep 1
hide_keyboard
sleep 0.5
tap_text "^Entrar$|^Sign in$" || fail "não achei o botão Entrar"

if ! wait_text "Conversas|Conversations" 30; then
  fail "o login não chegou à tela inicial (credencial inválida ou servidor fora); veja 99-falha-*.png"
fi
capture_pair 04-inicio

say "Abrindo Agentes..."
tap_text "^Agentes, rotinas e computadores$|^Bots, routines and computers$" || fail "não achei o link de Agentes"
wait_text "^Agentes$|^Bots$" 15 || fail "a lista de Agentes não abriu"
capture_pair 05-agentes
back_home || fail "não voltei para a tela inicial"

say "Abrindo uma conversa..."
exclude='^(Conversas|Conversations|Precisa de você|Needs you|Perguntas e aprovações|Questions and approvals|Agentes, rotinas e computadores|Bots, routines and computers|Memória|Memory|Sair|Sign out|Ativar notificações|Enable notifications|Notificações ativadas|Notifications enabled|Conversas anteriores|Older conversations|Turno|Trocar servidor|Change server|Voltar|Back)$'
if tap_first_link "$exclude"; then
  if wait_text "Mensagem para o agente|Message this Bot" 15; then
    capture_pair 06-conversa
    back_home || true
  else
    say "AVISO: a conversa não abriu; seguindo para Aprovações."
    back_home || true
  fi
else
  say "AVISO: não há conversa na tela inicial; seguindo para Aprovações."
fi

say "Abrindo Aprovações..."
tap_text "^Perguntas e aprovações$|^Questions and approvals$" || fail "não achei o link de Aprovações"
wait_text "Perguntas e aprovações|Questions and approvals|Nenhum pedido pendente|No pending requests" 15 \
  || fail "a tela de Aprovações não abriu"
capture_pair 07-aprovacoes
back_home || fail "não voltei para a tela inicial"

say "Abrindo Precisa de você..."
tap_text "^Precisa de você$|^Needs you$" || fail "não achei o link Precisa de você"
wait_text "Tarefas|Tasks|Sugestões|Suggestions|Nada precisa de você|Nothing needs you" 15 \
  || fail "a tela Precisa de você não abriu"
capture_pair 08-precisa
back_home || true

say "OK: fluxo concluído."
summarize
