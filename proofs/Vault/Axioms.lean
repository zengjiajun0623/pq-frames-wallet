import Lean
import Vault.Creation
import Vault.Mutants
import Vault.Examples
/-
`propext`, `Classical.choice` and `Quot.sound` are Lean's own three axioms. The command below looks at every declaration of these
proofs, helpers and examples included, and fails the build if one rests on anything else (`sorryAx`, `Lean.ofReduceBool` of
native_decide, an axiom of our own). Then the main theorems, one by one, for the reader.
-/
open Lean Elab Command in
run_cmd do
  let env ← getEnv
  let mut n : Nat := 0
  for (name, _) in (env.constants.fold (fun l n c => (n, c) :: l) []) do
    let some i := env.getModuleIdxFor? name | continue
    if (env.header.moduleNames[i.toNat]!).getRoot == `Vault then
      n := n + 1
      for a in ← liftCoreM (collectAxioms name) do
        unless [``propext, ``Classical.choice, ``Quot.sound].contains a do throwError "{name} rests on {a}"
  if n < 100 then throwError "only {n} declarations seen"
  logInfo m!"{n} declarations, no other axiom"

open Vault
#print axioms approve_needs_two
#print axioms approve_two_keys
#print axioms two_keys_approve
#print axioms fewer_than_two_fail
#print axioms change_means
#print axioms putKey_means
#print axioms replace_works
#print axioms good_for_ever
#print axioms birth
#print axioms always_ends
#print axioms no_other_door
#print axioms only_these_opcodes
#print axioms others_do_nothing
#print axioms other_frames_do_nothing
#print axioms odd_data_reverts
#print axioms the_vault_has_them
#print axioms creation_means
