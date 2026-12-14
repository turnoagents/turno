#!/bin/sh
# #491 M2 (#751) — guest network: static vfkit NAT addresses, internet out, no path back to the
# Mac's listeners or the private LAN. The API itself is vsock-only; this configures eth0 and
# blocks all host/RFC1918/link-local egress except DNS to the NAT gateway.
set -eu

# The Ubuntu rootfs does not autoload the Alpine netfilter modules; nft needs them before it can
# add the table/chain.
for m in nfnetlink nf_tables nf_tables_inet nft_payload nft_cmp nft_meta nft_set_rbtree nft_set_hash; do
  /sbin/modprobe "$m" 2>/dev/null || modprobe "$m" 2>/dev/null || true
done

ip link set lo up 2>/dev/null || /usr/sbin/ip link set lo up 2>/dev/null || true
ip addr add 127.0.0.1/8 dev lo 2>/dev/null || /usr/sbin/ip addr add 127.0.0.1/8 dev lo 2>/dev/null || true
ip link set eth0 up 2>/dev/null || /usr/sbin/ip link set eth0 up 2>/dev/null || true
ip addr add 192.168.64.2/24 dev eth0 2>/dev/null || /usr/sbin/ip addr add 192.168.64.2/24 dev eth0 2>/dev/null || true
ip route add default via 192.168.64.1 2>/dev/null || /usr/sbin/ip route add default via 192.168.64.1 2>/dev/null || true
printf 'nameserver 192.168.64.1\n' > /etc/resolv.conf

GW=$(ip route 2>/dev/null | awk '/default/ {print $3; exit}')
[ -n "${GW:-}" ] || GW=192.168.64.1

NFT=$(command -v nft || echo /usr/sbin/nft)
"$NFT" delete table inet turno 2>/dev/null || true
"$NFT" add table inet turno
"$NFT" add chain inet turno out '{ type filter hook output priority 0; policy accept; }'
"$NFT" add chain inet turno server_host
# Loopback inside the guest stays open (server <-> postgres <-> agent-computer <-> vsock-proxy).
# EXCEPT POSTGRES FOR THE BOT'S USER. The cluster trusts its loopback, and the agent's shell runs here
# as pwuser: without this it could open the database as its owner. The server, as apiuser, is the
# only one that may.
"$NFT" add rule inet turno out meta skuid "$(id -u pwuser)" tcp dport 5432 reject
"$NFT" add rule inet turno out oifname "lo" accept
# DNS resolution via the vfkit NAT gateway is required for public internet access.
"$NFT" add rule inet turno out ip daddr "$GW" udp dport 53 accept
"$NFT" add rule inet turno out ip daddr "$GW" tcp dport 53 accept
# Narrow per-boot exception chain for apiuser -> local Mac LLM (populated by s6/server/run).
"$NFT" add rule inet turno out jump server_host
# Deny everything else to the Mac host gateway, private LAN (RFC1918), link-local and CGNAT.
"$NFT" add rule inet turno out ip daddr "$GW" drop
"$NFT" add rule inet turno out ip daddr 10.0.0.0/8 drop
"$NFT" add rule inet turno out ip daddr 172.16.0.0/12 drop
"$NFT" add rule inet turno out ip daddr 192.168.0.0/16 drop
"$NFT" add rule inet turno out ip daddr 169.254.0.0/16 drop
"$NFT" add rule inet turno out ip daddr 100.64.0.0/10 drop
"$NFT" add rule inet turno out ip6 daddr fc00::/7 drop
"$NFT" add rule inet turno out ip6 daddr fe80::/10 drop

if ! "$NFT" list ruleset 2>/dev/null | grep -q "192.168.0.0/16"; then
  echo "net: nft private-network deny rules missing" > /dev/console
  exit 1
fi
if ! "$NFT" list ruleset 2>/dev/null | grep -q "dport 5432"; then
  echo "net: the database is open to the agent's shell; refusing" > /dev/console
  exit 1
fi
echo "net: blocked host gateway ($GW except DNS/53) and private/LAN ranges" > /dev/console
