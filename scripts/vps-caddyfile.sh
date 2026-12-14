#!/usr/bin/env bash
# The Caddyfile the VPS installer writes, on stdout.
#
# A SEPARATE FILE SO THE TEST READS THE SAME TEMPLATE. Domain mode asks Let's Encrypt for a
# certificate; the ACME contact is optional, and a `.local` address is refused by the CA ("contact
# email has invalid domain"), so it is written only when it can receive mail.
#
# Inputs: MODE (http|domain), DOMAIN, ALT_DOMAIN (optional), EMAIL.
set -euo pipefail

: "${MODE:?vps-caddyfile.sh: MODE is required}"

# The security headers every answer carries (#406, S-02).
#
# WHY THEY EXIST. The app shipped none: no HSTS, no CSP, no `nosniff`, no referrer policy, no
# permissions policy. The page loads third-party-less assets of its own, so the headers are cheap and
# the browser stops guessing. The CSP is a `Report-Only` first: the app is a single-page bundle and a
# running deployment may load a font or an image from a host this file does not know, and a blocking
# policy would break a screen instead of reporting it. `frame-ancestors` is enforced by both, because
# embedding the app in somebody else's frame is the thing this change closes.
#
# HSTS ONLY ON THE TLS SITE. Sent over plain HTTP it is ignored by every browser but still wrong to
# publish, and a local `:80` test would pin a scheme the person never asked for.
security_headers() {
  local hsts=${1:-no}
  if [ "$hsts" = "yes" ]; then
    printf '\theader Strict-Transport-Security "max-age=31536000; includeSubDomains"\n'
  fi
  cat <<'HEADERS'
	header X-Content-Type-Options "nosniff"
	header Referrer-Policy "strict-origin-when-cross-origin"
	header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=(), interest-cohort=()"
	header Content-Security-Policy "frame-ancestors 'none'"
	header Content-Security-Policy-Report-Only "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
HEADERS
}

if [ "$MODE" = "domain" ]; then
  case "${EMAIL:-}" in
    "" | *.local) ;;
    *) printf '{\n\temail %s\n}\n\n' "$EMAIL" ;;
  esac
  addresses="${DOMAIN:?vps-caddyfile.sh: DOMAIN is required}"
  if [ -n "${ALT_DOMAIN:-}" ]; then
    addresses="$addresses, $ALT_DOMAIN"
  fi
  printf '%s {\n\tencode zstd gzip\n' "$addresses"
  security_headers yes
  printf '\t@internal path /internal/*\n\trespond @internal 404\n\treverse_proxy turno:3001\n}\n'
else
  printf ':80 {\n\tencode zstd gzip\n'
  security_headers no
  printf '\t@internal path /internal/*\n\trespond @internal 404\n\treverse_proxy turno:3001\n}\n'
fi
