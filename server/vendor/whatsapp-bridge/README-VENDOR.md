# WhatsApp bridge (vendored from Hermes)

Source: `NousResearch/hermes-agent`, commit `3b42157858` (the same runtime pinned by
`server/scripts/hermes-runtime-install.sh`). MIT, Copyright (c) 2025 Nous Research. The license text
is in `LICENSE`; the passkey adaptation notice is in `PASSKEY-LICENSE`.

This directory is only the Baileys transport: it opens the WhatsApp Web socket and exposes
`/messages`, `/send`, `/health` and a few media helpers. The Turno turn, the approvals, the costs,
the guards and the contact model stay in `server/src/delivery`; the Hermes gateway is not used.

Local changes on top of the upstream copy:

- `bridge.js`: optional `OPENBOT_BRIDGE_TOKEN` bearer check on every route (loopback is not an
  authorization boundary), and `GET /check-number` using `sock.onWhatsApp` so a Brazilian number
  without the ninth digit is refused before a send that would stay at ack 0.
- `status_ack.js`: acks WhatsApp's top-level `<status>` stanzas, ported from
  `NousResearch/hermes-agent` PR #163675 (MIT, commit `24dc31bc`). `bridge.js` installs it in
  `startSocket()`. Baileys 7.0.0-rc13 registers no `CB:status`, so the stanza went unacked and
  WhatsApp held the inbound queue for ~50 min. The module is a no-op on a release that already
  listens, so a future Baileys bump does not ack twice.
- No other behavioural change. Tests from the upstream tree are not vendored.

Install the Node dependencies with `npm ci` in this directory (the lockfile is pinned). The server
passes `--pair-json`, so the QR arrives as a JSON line and is rendered by the app, never logged.
