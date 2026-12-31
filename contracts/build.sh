#!/usr/bin/env bash
# Assembles the vault with geas v0.3.3 (go install github.com/fjl/geas/cmd/geas@v0.3.3) and writes vault/code.ts.
set -euo pipefail
cd "$(dirname "$0")"
geas=${GEAS:-../.tools/geas}
# geas does not know the frame instructions, so its stack checker cannot follow them.
{
  echo '/** Made by contracts/build.sh from contracts/*.geas. Do not edit. */'
  echo "export const RUNTIME = '0x$($geas -no-nl -no-stackcheck vault.geas)';"
  echo "export const CREATION = '0x$($geas -no-nl -no-stackcheck create.geas)';"
} > "${1:-../vault/code.ts}"
