#!/usr/bin/env bash
# The address a person reaches, shared by install-vps.sh and the kit's test.
#
# Sourced, not executed. resolve_address() sets PUBLIC_URL and ADDRESS from the installer's
# resolved ARG_PUBLIC_URL, MODE, DOMAIN and HTTP_PORT. An explicit --public-url wins and never
# asks the lookup service; without it, a no-domain install asks api.ipify.org once for the IPv4
# the internet sees, then falls back to the machine's first address.
#
# PUBLIC_URL and ADDRESS are read by install-vps.sh, which sources this file.
# shellcheck disable=SC2034

public_ip() {
  # The address a person reaches, not the container's. Prefer an explicit --public-url; then the
  # public IPv4 the internet sees; then the first address on the machine (a private VPC address on
  # a provider that does not answer the lookup).
  local detected=""
  if command -v curl >/dev/null 2>&1; then
    detected=$(curl -4 -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)
  fi
  if [ -z "$detected" ]; then
    detected=$(hostname -I 2>/dev/null | awk '{print $1}')
  fi
  printf '%s' "$detected"
}

resolve_address() {
  if [ -n "${ARG_PUBLIC_URL:-}" ]; then
    [[ "$ARG_PUBLIC_URL" =~ ^https?://[^[:space:]]+$ ]] || {
      printf 'turno: --public-url inválido: %s\n' "$ARG_PUBLIC_URL" >&2
      return 1
    }
    PUBLIC_URL=${ARG_PUBLIC_URL%/}
    ADDRESS=$PUBLIC_URL
  elif [ "${MODE:-}" = "domain" ]; then
    PUBLIC_URL="https://$DOMAIN"
    ADDRESS="https://$DOMAIN"
  else
    local host
    host=$(public_ip)
    if [ -z "$host" ]; then
      printf 'turno: não foi possível detectar o endereço público; passe --public-url http://IP:PORTA\n' >&2
      return 1
    fi
    if [ "${HTTP_PORT:-80}" = "80" ]; then
      PUBLIC_URL="http://$host"
    else
      PUBLIC_URL="http://$host:$HTTP_PORT"
    fi
    ADDRESS=$PUBLIC_URL
  fi
}
