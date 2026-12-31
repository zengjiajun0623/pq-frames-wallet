#!/usr/bin/env bash
# Builds src/leansphincs.wasm from leanVM's lean_sphincs crate at the commit of release bindings-v0.25.0, the one
# hegota-devnet-1 pins. Runs cargo in a pinned Rust image. Needs git and Docker.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
leanvm=$here/.work/leanVM
commit=9e2be15fa108cebd2b374f20e7e5955af6cacdbf
image=${RUST_IMAGE:-rust:1-slim-bookworm}
if [ "$(git -C "$leanvm" rev-parse HEAD 2>/dev/null)" != "$commit" ]; then
  rm -rf "$leanvm"; git init -q "$leanvm"
  git -C "$leanvm" remote add origin https://github.com/leanEthereum/leanVM.git
  git -C "$leanvm" sparse-checkout set --no-cone /Cargo.toml /crates/lean_sphincs/ /crates/keccak256/
  git -C "$leanvm" fetch -q --depth 1 --filter=blob:none origin "$commit"
  git -C "$leanvm" checkout -q FETCH_HEAD
fi
docker run --rm --cpus 6 -v "$here:/w" -w /w "$image" sh -c \
  'rustup target add wasm32-unknown-unknown >/dev/null 2>&1; rustc --version; cargo build --release --target wasm32-unknown-unknown'
cp "$here/target/wasm32-unknown-unknown/release/leansphincs_wasm.wasm" "$here/../src/leansphincs.wasm"
sha256sum "$here/../src/leansphincs.wasm"
