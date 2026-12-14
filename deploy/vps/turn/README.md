# Central + coturn — deployment notes

This directory is the deployment *template*. No secret is stored here.

1. Build the central image for arm64 outside the CAX11, load it, and set `TURN_CENTRAL_IMAGE` in
   `/opt/turno/turn/.env` (mode 0600). The same file carries `ACCOUNT_SIGNING_SECRET` (the account's
   `BETTER_AUTH_SECRET`), `CENTRAL_SIGNALING_ORIGIN=https://app.turnoagents.com`, and the two TURN
   secrets generated on the server. The full procedure is in
   `Shared/turno/entregas/2026-11-28/central-producao-vertice/PLANO.md`.
2. Copy `turnserver.conf`, `docker-compose.yml` and `Caddyfile.signal` to `/opt/turno/turn`.
   Replace `CHANGE_ME_PUBLIC_IP` and `CHANGE_ME_TURN_SHARED_SECRET`, then
   `chown 65534:65534 turnserver.conf` and `chmod 600` it and the certs: the coturn process is
   `nobody`.
3. Put the `turn.turnoagents.com` certificate in `certs/fullchain.pem` and `certs/privkey.pem`
   (Certbot webroot; the Caddy snippet for the ACME path is in the plan). `turn` must be DNS-only,
   not a Cloudflare proxy.
4. `docker compose -p turno-turn up -d` (from this directory). The `turno_app` network must already
   exist: it is the one `docker compose -p turno` created for the app and Caddy.
5. Add `Caddyfile.signal` to `/opt/turno/Caddyfile` and reload Caddy. Open only 3478/udp+tcp,
   5349/tcp and 49160–49200/udp in the Hetzner firewall and UFW. Do **not** open 443 for coturn:
   Caddy owns it.
6. Check `curl https://signal.turnoagents.com/health`, `openssl s_client -connect
   turn.turnoagents.com:5349`, and a `turnutils_stunclient` from outside the server.

The central's hello now carries `stun:turn.turnoagents.com:3478` and, when the TURN secret is
configured, a short-lived TURN credential per device. Without `TURN_SHARED_SECRET` it carries only
STUN and the direct path still works.
