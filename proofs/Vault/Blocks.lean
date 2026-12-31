import Lean
import Vault.Code
/-
What each straight piece of the vault's bytes does, for every call, memory and storage. Each statement is checked by
the Lean kernel by running `step` on the bytes. Nothing here has to be trusted.
-/
namespace Vault
set_option maxRecDepth 100000

open Lean Meta Elab Tactic in
/-- Closes `a = b` by `Eq.refl a` and leaves the whole check to the kernel (the elaborator would be slow).
An option can switch the kernel off during a build; `check.sh` therefore runs it again on the result (leanchecker). -/
elab "kernel_rfl" : tactic => liftMetaFinishingTactic fun g => do
  let some (_, a, _) := (← instantiateMVars (← g.getType)).eq? | throwError "not an equation"
  g.assign (← mkEqRefl a)

/-- The verifier address in the code, as a word. -/
abbrev LEAN : Word := 0x81a3#256

variable (c : Call) (tx : FrameTx) (n : Nat) (m : Memory) (sto : Storage)

theorem block_entry : run code c (n + 9) ⟨0, [], m, sto⟩ =
    run code c n ⟨0xe, [0x16, flag (0xaa#256 = c.caller.setWidth 256)], mstore m 0 (0x2828#256 <<< 240), sto⟩ := by
  kernel_rfl

theorem block_self : run code c (n + 4) ⟨0xf, [], m, sto⟩ =
    run code c n ⟨0x14, [0x6f, flag (c.address.setWidth 256 = c.caller.setWidth 256)], m, sto⟩ := by
  kernel_rfl

theorem block_other : run code c (n + 1) ⟨0x15, [], m, sto⟩ = .stop sto := by kernel_rfl

theorem block_frame : run code { c with tx := some tx } (n + 4) ⟨0x16, [], m, sto⟩ =
    run code { c with tx := some tx } n ⟨0x1c, [BitVec.ofNat 256 tx.current, 2], m, sto⟩ := by
  kernel_rfl

theorem block_frame_none : run code { c with tx := none } (n + 4) ⟨0x16, [], m, sto⟩ = .halt := by kernel_rfl

theorem block_mode (mode : Word) : run code c (n + 3) ⟨0x1d, [mode], m, sto⟩ =
    run code c n ⟨0x22, [0x24, flag (1#256 = mode)], m, sto⟩ := by
  kernel_rfl

theorem block_not_verify : run code c (n + 1) ⟨0x23, [], m, sto⟩ = .stop sto := by kernel_rfl

/-- Memory after the two words of a key are written. -/
def withKey (a b : Word) : Memory := mstore (mstore m 2 a) 34 b
/-- The answer of HASCLAIM for the claim in memory. -/
def asks : Bool := hasClaim tx LEAN (slice m 0 82)

theorem block_verify :
    let m0 := withKey m (sto 0) (sto 1)
    let m1 := withKey m0 (sto 2) (sto 3)
    let m2 := withKey m1 (sto 4) (sto 5)
    run code { c with tx := some tx } (n + 42) ⟨0x24, [], m, sto⟩ =
      run code { c with tx := some tx } n
        ⟨0x64, [0x69, flag ((1#256).toNat < (flag (asks tx m2) + flag (asks tx m1) + flag (asks tx m0)).toNat)], m2, sto⟩ := by
  intro m0 m1 m2; kernel_rfl

theorem block_fail : run code c (n + 4) ⟨0x65, [], m, sto⟩ = .revert := by kernel_rfl

theorem block_approve : run code c (n + 4) ⟨0x69, [], m, sto⟩ =
    run code c n ⟨0x6e, [0, 0, 3], m, sto⟩ := by
  kernel_rfl

/-- Calldata word at offset `a`; zeros follow the end. -/
def dataWord (a : Nat) : Word := wordOf fun i => c.data.getD (a + i) 0

theorem block_size : run code c (n + 5) ⟨0x6f, [], m, sto⟩ =
    run code c n ⟨0x76, [0x65, 41#256 ^^^ BitVec.ofNat 256 c.data.length], m, sto⟩ := by
  kernel_rfl

theorem block_slot : run code c (n + 7) ⟨0x77, [], m, sto⟩ =
    run code c n ⟨0x81, [0x65, flag ((dataWord c 0 >>> 248).toNat > (2#256).toNat)], m, sto⟩ := by
  kernel_rfl

theorem block_signed : run code { c with tx := some tx } (n + 14) ⟨0x82, [], m, sto⟩ =
    run code { c with tx := some tx } n ⟨0x98, [0x65, flag (flag (asks tx (withKey m (dataWord c 1) (dataWord c 33))) = 0)],
      withKey m (dataWord c 1) (dataWord c 33), sto⟩ := by
  kernel_rfl

theorem block_signed_none : run code { c with tx := none } (n + 12) ⟨0x82, [], m, sto⟩ = .halt := by kernel_rfl

theorem block_differs0 : run code c (n + 13) ⟨0x99, [], m, sto⟩ =
    run code c n ⟨0xaa, [0x65, flag ((mload m 34 ^^^ sto 1) ||| (mload m 2 ^^^ sto 0) = 0)], m, sto⟩ := by
  kernel_rfl
theorem block_differs1 : run code c (n + 13) ⟨0xab, [], m, sto⟩ =
    run code c n ⟨0xbd, [0x65, flag ((mload m 34 ^^^ sto 3) ||| (mload m 2 ^^^ sto 2) = 0)], m, sto⟩ := by
  kernel_rfl
theorem block_differs2 : run code c (n + 13) ⟨0xbe, [], m, sto⟩ =
    run code c n ⟨0xd0, [0x65, flag ((mload m 34 ^^^ sto 5) ||| (mload m 2 ^^^ sto 4) = 0)], m, sto⟩ := by
  kernel_rfl

theorem block_write : run code { c with static := false } (n + 17) ⟨0xd1, [], m, sto⟩ =
    .stop (sstore (sstore sto ((dataWord c 0 >>> 248) <<< 1) (mload m 2)) (1 + ((dataWord c 0 >>> 248) <<< 1)) (mload m 34)) := by
  kernel_rfl

theorem block_write_static : run code { c with static := true } (n + 10) ⟨0xd1, [], m, sto⟩ = .halt := by kernel_rfl

end Vault
