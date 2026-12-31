#!/usr/bin/env bash
# Checks everything that is proved. Needs Lean's version manager (elan) and python3; takes about a minute after the first download.
#   ./check.sh [wallet repo, default: the folder above this one]
set -euo pipefail
unset CDPATH LEAN_PATH LEAN_SRC_PATH ELAN_TOOLCHAIN
here=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
repo=$(cd "${1:-$here/..}" && pwd)
cd "$here"
export PATH="${HOME:-}/.elan/bin:$PATH"
fail() { echo "FAILED: $*" >&2; exit 1; }
command -v lake >/dev/null || fail "lake not found: install elan, https://lean-lang.org/install"
# Only these files, with exactly these contents (sha256), in an empty folder: nothing else in the repository can take part.
# After an intended change: python3 scripts/pin.py
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
python3 -I -c '
import hashlib, pathlib, sys
for line in sys.stdin:
    want, name = line.split()
    data = pathlib.Path(name).read_bytes().replace(b"\r\n", b"\n")
    if hashlib.sha256(data).hexdigest() != want: sys.exit(name + " is not the file this script was written for")
    out = pathlib.Path(sys.argv[1], name); out.parent.mkdir(parents=True, exist_ok=True); out.write_bytes(data)
' "$work" <<'PINS' || fail "a file of the proofs was changed"
ba80549a1fed58beda5f3084cb73d5e0b2c07b6399023630b660cd9f6ca00ac8  scripts/code.py
8a0afd16efb0c1a2c4c6510a801fd8752b26dece638a488b1d12de89c45c0b87  lakefile.toml
af20d7015043ede9539a392c39ac8da594111e9f002083d44cd00172be7a308e  lake-manifest.json
8fb7c58358b1b6d48fcc33c9b1346e0b3e1e0fca517e1e3c0f8d36860b75c205  lean-toolchain
b12128d6d8c97a9d837bc111bd31e1ade9e149fb4dd28a2fae4ed7b328d9f2a4  Vault.lean
214ab19a2efc99f713a8df3dd37fd608b3abb465df44d8f018983200e7b1d1f5  Vault/Axioms.lean
023f99be50f5f5cc694533868300b95a3cd3e087253a3fd0c17b89daa9bb4c6c  Vault/Blocks.lean
f7ce20fcb40e3ce2855d6208e7926b367d017b8b547146cae58b72e2468b7d03  Vault/Bytes.lean
30535a1c2622b228ae49db800de80916393e0f867ce0af3cbf0c6566b7245ece  Vault/Code.lean
efdbf6ad63ae2380014c5b447dfac35ab9ff6c1dd51b53a13518ded566645f39  Vault/Creation.lean
a633e56028e717d915693e4c3afd424314dd5d4819dd742e32e6176d53fc1382  Vault/Evm.lean
a7a67311a20359316cb24a4490dec2e0bfe71dc9e7fab091032f7aa241f35dcb  Vault/Examples.lean
bbfe66fb4bb85e0ce403198cd7dcb63c3b22cb1fcbc0b06d4dfe4fa7619f3efb  Vault/Frames.lean
c15f612c624e23b0c8a838d7068f48042f14dfca684fdd02203ee7020b69a6a0  Vault/MutantCode.lean
e220dc1ed9f0c11a118ba16c4f309046c82f28baa4c896af8cdc34ac6dfc1ec7  Vault/Mutants.lean
73906e454d1090ca7c38dfd30581052f63141d2792431828cc7665928a7af81d  Vault/Paths.lean
5b04199af5b7796bb2e172ebd780c270532e666779619c6c56476720f94e00a7  Vault/Theorems.lean
PINS
cd "$work"
python3 -I scripts/code.py --check "$repo" || fail "the proofs are about other bytes than those in vault/code.ts"
echo "1. the proved bytes are the bytes in $repo/vault/code.ts"
lake build --wfail Vault >/dev/null || fail "a proof does not hold or is not finished (run: lake build Vault)"
echo "2. Lean accepts every proof"
lake env leanchecker Vault || fail "the kernel does not accept what the build wrote"
echo "3. Lean's kernel, run again on everything the build wrote, accepts it"
seen=$(lake env lean Vault/Axioms.lean) || fail "$seen"
echo "$seen"
grep -q ' declarations, no other axiom' <<<"$seen" || fail "the axioms were not looked at"
for t in approve_needs_two approve_two_keys two_keys_approve fewer_than_two_fail change_means putKey_means replace_works good_for_ever birth always_ends no_other_door only_these_opcodes others_do_nothing other_frames_do_nothing odd_data_reverts the_vault_has_them creation_means; do
  grep -qF "'Vault.$t' depends on axioms: [propext, Classical.choice, Quot.sound]" <<<"$seen" || fail "$t is missing or rests on another axiom"
done
echo "4. everything rests on Lean's own three axioms and nothing else"
