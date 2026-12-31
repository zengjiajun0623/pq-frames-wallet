import Vault.Theorems
/-
The creation code. The wallet deploys `creationHead ++ code ++ the account, 32 bytes`. It needs five opcodes that the vault itself
does not have; they are defined here (TO BE TRUSTED, down to `runCreation`), so that the model of the vault stays as small as it is.
-/
namespace Vault
set_option maxRecDepth 100000

inductive Deployed
  | returned (data : Bytes)      -- RETURN: this becomes the code of the new contract
  | ended (o : Outcome)

/-- Memory after CODECOPY: `n` bytes of the code from `src`, zeros past its end, at `dst`. -/
def codecopy (init : Bytes) (m : Memory) (dst src n : Nat) : Memory :=
  fun i => if dst ≤ i ∧ i < dst + n then init.getD (src + (i - dst)) 0 else m i

def runCreation (init : Bytes) (origin : Addr) (c : Call) : (gas : Nat) → State → Deployed
  | 0, _ => .ended .outOfGas
  | gas + 1, s =>
    let next (n : Next) : Deployed := match n with
      | .go s' => runCreation init origin c gas s'
      | .done o => .ended o
    match (init.getD s.pc 0).toNat, s.stack with
    | 0x03, a :: b :: r => next (s.next ((a - b) :: r))                        -- SUB
    | 0x32, r => next (s.next (origin.setWidth 256 :: r))                      -- ORIGIN
    | 0x38, r => next (s.next (BitVec.ofNat 256 init.length :: r))             -- CODESIZE
    | 0x39, d :: a :: n :: r => next ({ s with mem := codecopy init s.mem d.toNat a.toNat n.toNat }.next r)  -- CODECOPY
    | 0xf3, a :: n :: _ => .returned (slice s.mem a.toNat n.toNat)             -- RETURN
    | 0x03, _ | 0x39, _ | 0xf3, _ => .ended .halt
    | _, _ => next (step init c s)

/-- What the wallet deploys for `account`. -/
def initCode (account : Word) : Bytes := creationHead ++ code ++ (List.range 32).map (byteAt account)

def deploy (account : Word) (origin : Addr) (c : Call) (gas : Nat) : Deployed :=
  runCreation (initCode account) origin c gas { pc := 0, stack := [], mem := fun _ => 0, sto := fun _ => 0 }

/-! ## Steps on the way -/

def after (account : Word) : Memory := codecopy (initCode account) (fun _ => 0) 0 259 32

theorem creation_start (account : Word) (origin : Addr) (c : Call) (n : Nat) : deploy account origin c (n + 11) =
    runCreation (initCode account) origin c n ⟨0xe, [0x18, origin.setWidth 256 ^^^ mload (after account) 0], after account, fun _ => 0⟩ := by
  kernel_rfl

theorem creation_yes (account : Word) (origin : Addr) (c : Call) (n : Nat) (m : Memory) :
    runCreation (initCode account) origin c (n + 9) ⟨0xe, [0x18, 0], m, fun _ => 0⟩ = .returned code := by
  kernel_rfl

theorem creation_jump (account : Word) (origin : Addr) (c : Call) (n : Nat) (m : Memory) (x : Word) (h : x ≠ 0) :
    runCreation (initCode account) origin c (n + 5) ⟨0xe, [0x18, x], m, fun _ => 0⟩ = .ended .revert := by
  have e : step (initCode account) c ⟨0xe, [0x18, x], m, fun _ => 0⟩ =
      if x = 0 then .go ⟨0xf, [], m, fun _ => 0⟩ else .go ⟨0x18, [], m, fun _ => 0⟩ := by kernel_rfl
  rw [ite_eq_right h] at e
  have b : runCreation (initCode account) origin c (n + 5) ⟨0xe, [0x18, x], m, fun _ => 0⟩ =
      match step (initCode account) c ⟨0xe, [0x18, x], m, fun _ => 0⟩ with
      | .go s' => runCreation (initCode account) origin c (n + 4) s'
      | .done o => .ended o := by kernel_rfl
  rw [b, e]
  show runCreation (initCode account) origin c (n + 4) ⟨0x18, [], m, fun _ => 0⟩ = .ended .revert
  kernel_rfl

theorem reads_account (account : Word) : mload (after account) 0 = account := by
  apply mload_congr
  intro i hi
  have h : after account (0 + i) = (initCode account).getD (259 + i) 0 := by
    have : 0 ≤ 0 + i ∧ 0 + i < 0 + 32 := by omega
    rw [after, codecopy, ite_eq_left this]
    congr 1; omega
  have l : (creationHead ++ code).length = 259 := by decide
  rw [h, initCode, List.getD, List.getElem?_append_right (by omega), l, show 259 + i - 259 = i by omega]
  simp [hi]

/-! ## The theorem -/

/-- **Creation.** Only in a transaction (frame) whose ORIGIN is the account named at the end does it deploy anything, and then exactly the
proved bytes; for any other origin it reverts. For every account, origin, call and gas of at least 20 instructions; 32-byte names
that are not addresses match no origin. -/
theorem creation_means (account : Word) (origin : Addr) (c : Call) {gas : Nat} (h : 20 ≤ gas) :
    deploy account origin c gas = if account = origin.setWidth 256 then .returned code else .ended .revert := by
  obtain ⟨n, rfl⟩ : ∃ n, gas = n + 20 := ⟨gas - 20, by omega⟩
  have s := creation_start account origin c (n + 9)
  rw [reads_account] at s
  rw [show n + 20 = n + 9 + 11 by omega, s]
  by_cases e : account = origin.setWidth 256
  · rw [ite_eq_left e, e, BitVec.xor_self]
    exact creation_yes _ origin c n _
  · rw [ite_eq_right e]
    exact creation_jump account origin c (n + 4) _ _ fun x => e (BitVec.xor_eq_zero_iff.1 x).symm

end Vault
