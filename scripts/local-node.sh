#!/usr/bin/env bash
# One Ethrex node in dev mode with hegota-devnet-1's rules: its published genesis, Bogota active from block 0, chain id
# 8141001 so that nothing signed here is valid on the devnet. RPC on 127.0.0.1:18545, engine API on 18551 (its JWT
# secret is all zeros: this chain is disposable). Usage: local-node.sh [start|stop|logs]
set -euo pipefail
image=ethpandaops/ethrex:hegota-devnet-1
# MANUAL=1 starts a second node without a block producer, on 18645 and 18651: scripts build its blocks themselves.
name=fw-ethrex rpc=18545 engine=18551 mode=--dev
[ -z "${MANUAL:-}" ] || { name=fw-ethrex-manual rpc=18645 engine=18651 mode=--p2p.disabled; }
dir=${LOCAL_DIR:-$(cd "$(dirname "$0")/.." && pwd)/.local}
case "${1:-start}" in
  stop) docker rm -f "$name"; exit ;;
  logs) exec docker logs -f --tail 50 "$name" ;;
esac
mkdir -p "$dir"
if [ ! -f "$dir/genesis.json" ]; then
  curl -fsSL https://config.hegota-devnet-1.ethpandaops.io/el/genesis.json | python3 -c '
import json, sys
g = json.load(sys.stdin)
g["config"]["chainId"] = 8141001
g["config"]["bogotaTime"] = 0
# The well-known public development key.
g["alloc"]["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"] = {"balance": hex(10**24)}
json.dump(g, sys.stdout)' > "$dir/genesis.json"
fi
printf '%064d' 0 > "$dir/jwt.hex"
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" --cpus 2 -m 4g -p 127.0.0.1:$rpc:8545 -p 127.0.0.1:$engine:8551 \
  -v "$dir/genesis.json:/genesis.json:ro" -v "$dir/jwt.hex:/jwt.hex:ro" "$image" \
  $mode --network /genesis.json --datadir /data --http.addr 0.0.0.0 --http.port 8545 --http.api eth,net,web3,debug,txpool,testing \
  --authrpc.addr 0.0.0.0 --authrpc.port 8551 --authrpc.jwtsecret /jwt.hex >/dev/null
echo "started $name on http://127.0.0.1:$rpc"
