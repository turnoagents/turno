# desktop/vm-guest — convidado de produção da VM (#491 M2)

Tudo que roda DENTRO da VM, igual nos dois marcos (Mac e WSL2). O `scripts/vm/Dockerfile.vm` da M1
copia esta árvore para `/opt/turno/vm-guest` e o `s6/` para `/etc/s6-overlay`.

## Layout

- `init/turno-init` — init do initrd: proc/sys/dev, disco de dados, `switch_root` para o rootfs.
- `s6/` — serviços s6-rc em execline, lidos do `/opt/turno-env` (o app grava pelo vsock; nada de
  token no rootfs): `data-mount` (oneshot), `postgres`, `migrate` (oneshot), `server`, `worker`,
  `agent-computer`, `turno-guest` e `vsock-proxy`.
- `scripts/data-mount.sh` — monta o disco de dados em `/var/lib/postgresql` e faz bind de
  `/opt/data`, `/workspace` e `/profiles`.
- `scripts/migrate.sh` — as mesmas migrações do serviço `migrate` do compose.
- `scripts/net.sh` — NAT para a internet, sem alcançar o Mac (dropa o porto de teste no gateway).
- `scripts/selftest.sh` — health, Postgres, migrações e o porto do Mac inalcançável.
- `agent/guest-agent.c` — vsock 1025: `GET`/`SET <epoch>` e `SHUTDOWN` (o power-off da M3). O relay
  da API em 1024 é o `vsock/`.
- `vsock/` — `turno-vsock-proxy`: AF_VSOCK 1024 → 127.0.0.1:3001, só bytes; teste em `src/lib.rs`.

## Build (pesado, via `pesado.sh`)

- `vsock/`: `cargo build --target aarch64-unknown-linux-musl --release`.
- `agent/guest-agent.c`: `aarch64-linux-musl-gcc -static`.
- As duas saídas entram na imagem da M1 (`/opt/turno/vm-guest/...`) antes do starage `rootfs`.

## Critério de aceite

Com os assets da M1: 10 partidas com `/health` ≤30 s, `selftest.sh` verde, 3 kill -9 do vfkit com
o banco íntegro e o `curl` do convidado ao ouvinte de teste do Mac falhando.
