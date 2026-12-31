#!/usr/bin/env bash
# The model against a real client: starts a chain of its own in docker, runs the cases, asks the model the same, compares.
# Needs docker, curl, python3, elan, and `npm ci` done in the wallet repo. Ports 28645 and 28651. About 10 minutes for N=300.
#   SEED=1 N=300 test/run.sh [wallet repo, default: the folder above proofs/]
set -euo pipefail
w=$(cd "${1:-$(dirname "$0")/../..}" && pwd)
cd "$(dirname "$0")/.."
export SEED=${SEED:-1} N=${N:-300} PATH="$HOME/.elan/bin:$PATH"
[ -d "$w/node_modules" ] || { echo "run npm ci in $w first" >&2; exit 1; }
o=$PWD/.lake/compare-$SEED; mkdir -p "$o"
name=vault-proof-ethrex
lake build replay >/dev/null
node() { docker run --rm --network host --cpus 2 -m 3g -u "$(id -u)" -v "$w:/wallet:ro" -v "$PWD/test:/test:ro" -v "$o:/out" -e SEED -e N \
  -e RPC_URL=http://127.0.0.1:28645 -e ENGINE_URL=http://127.0.0.1:28651 node:26-slim node "$@"; }
# the test network's genesis, all its rules active from block 0, another chain id
[ -f "$o/base.json" ] || curl -fsSL https://config.hegota-devnet-1.ethpandaops.io/el/genesis.json | python3 -c '
import json, sys
g = json.load(sys.stdin)
g["config"]["chainId"] = 8141001
g["config"]["bogotaTime"] = 0
json.dump(g, sys.stdout)' > "$o/base.tmp"
[ -f "$o/base.json" ] || mv "$o/base.tmp" "$o/base.json"
printf '%064d' 0 > "$o/jwt.hex"
node /test/compare.ts genesis /out/base.json /out/genesis.json
docker rm -f $name >/dev/null 2>&1 || true
trap 'docker rm -f $name >/dev/null' EXIT
docker run -d --name $name --cpus 2 -m 4g -p 127.0.0.1:28645:8545 -p 127.0.0.1:28651:8551 \
  -v "$o/genesis.json:/genesis.json:ro" -v "$o/jwt.hex:/jwt.hex:ro" ethpandaops/ethrex@sha256:63ee13e0d89c1f5b7ec804ee5a8640f0ca45e31180294cdd2f98a03fc7bf9e2f \
  --p2p.disabled --network /genesis.json --datadir /data --http.addr 0.0.0.0 --http.port 8545 --http.api eth,net,web3,debug,txpool,testing \
  --authrpc.addr 0.0.0.0 --authrpc.port 8551 --authrpc.jwtsecret /jwt.hex >/dev/null
sleep 6
node /test/compare.ts run /out/cases.txt
.lake/build/bin/replay "$o/cases.txt" > "$o/model.txt"
python3 test/diff.py "$o/cases.txt" "$o/model.txt"
