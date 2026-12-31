# The signer

Part of [an Ethereum wallet built to survive quantum and frontier AI development](../README.md). Its signatures rest on hashes
alone, not on the elliptic-curve maths that quantum computers would break and that AI is starting to threaten.

`src/leansphincs.wasm` is leanVM's `lean_sphincs` crate at commit `9e2be15f` (release `bindings-v0.25.0`, MIT or
Apache-2.0), unmodified, behind the 60-line C ABI in `src/lib.rs`. `./build.sh` rebuilds it with Docker.

    sha256 b298a5e7891496b219d5825a61b71587cb6ca7d49704746df3cb7492bb893a48   (rustc 1.101.0)
