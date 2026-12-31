import Vault.Mutants
/-
Written by the independent reviewer: the hypotheses of the theorems can be met (so they are not empty), and three examples of what
the theorems do not say.
-/
namespace Vault
set_option maxRecDepth 100000

def scene : FrameTx := txOf LEANSPHINCS_VERIFIER [0x11, 0x22] (approveFrame 1)
theorem sg (i : Fin 2) : Signed scene (key three i.val) := by
  have h : ∀ i : Fin 2, counts scene three i.val = true := by decide
  exact (counts_iff _ (three_clean i.val (by omega))).1 (h i)

-- 1. hypotheses of two_keys_approve are satisfiable
example : execute code (verify [0x11, 0x22]) three enough = .approve 3 three :=
  two_keys_approve (tx := scene) (f := approveFrame 1) (i := 0) (j := 1) three_clean (Nat.le_refl _) rfl rfl rfl rfl
    ⟨rfl, rfl, rfl, ⟨rfl, rfl⟩, rfl, rfl⟩ (by decide) (by decide) (sg 0) (sg 1)

-- concrete runs of the key write
def c3 (s : Byte) (b : Byte) : Call := write [0x11, 0x22, 0x33, 0x99] (s :: k b) (by simp [k])
theorem rw_ok : execute code (c3 0 0x99) three enough = .stop (putKey three 0 (k 0x99)) := by
  have hs : Signed (txOf LEANSPHINCS_VERIFIER [0x11, 0x22, 0x33, 0x99] { mode := 2, flags := 0, target := none, data := 0 :: k 0x99 }) (k 0x99) := by
    have h := (counts_iff (txOf LEANSPHINCS_VERIFIER [0x11, 0x22, 0x33, 0x99] { mode := 2, flags := 0, target := none, data := 0 :: k 0x99 })
      (putKey_same three (s := 0) (by decide) (k := k 0x99) (by decide)).2).1 (by decide)
    rwa [(putKey_same three (s := 0) (by decide) (k := k 0x99) (by decide)).1] at h
  refine replace_works (Nat.le_refl _) rfl (by decide) rfl (by decide) rfl (by decide) rfl hs ?_
  have h : ∀ i : Fin 3, key three i.val ≠ k 0x99 := by decide
  exact fun i hi => h ⟨i, hi⟩

-- 2. leftovers: slot 1 holds key 11.. with rubbish behind it
def left : Storage := fun x => if x = 2 then wordOf (fun _ => 0x11) else if x = 3 then wordOf (fun j => if j < 8 then 0x11 else 0xee) else 0
def isStop : Outcome → Bool | .stop _ => true | _ => false
theorem isStop_eq {o : Outcome} (h : isStop o = true) (sto : Storage) : o = .stop (o.storage sto) := by cases o <;> simp_all [isStop, Outcome.storage]
theorem w0 : isStop (execute code (c3 0 0x11) left enough) = true := by decide +kernel
def s1 := (execute code (c3 0 0x11) left enough).storage left
/-- After a successful change the same key is in slots 0 and 1; it was in slot 1 before. "was in no slot" is false here. -/
theorem was_in_a_slot : key left 1 = k 0x11 ∧ key s1 0 = k 0x11 ∧ key s1 1 = k 0x11 := by decide +kernel
-- birth is satisfiable, even from this storage
theorem w1' : isStop (execute code (c3 1 0x22) s1 enough) = true := by decide +kernel
def s2 := (execute code (c3 1 0x22) s1 enough).storage s1
theorem w2' : isStop (execute code (c3 2 0x33) s2 enough) = true := by decide +kernel
def s3 := (execute code (c3 2 0x33) s2 enough).storage s2
theorem birth_happens : Good s3 :=
  (birth (k0 := k 0x11) (k1 := k 0x22) (k2 := k 0x33) (c0 := c3 0 0x11) (c1 := c3 1 0x22) (c2 := c3 2 0x33) (g0 := enough) (g1 := enough) (g2 := enough)
    ⟨rfl, by decide, rfl, isStop_eq w0 left⟩ ⟨rfl, by decide, rfl, isStop_eq w1' s1⟩ ⟨rfl, by decide, rfl, isStop_eq w2' s2⟩).2.2.2.1

-- 3. without "enough gas" the three lines of part 4 do not hold
example : execute code (write [] [] (by decide) 0xbad#160) three 3 = .outOfGas := by kernel_rfl
example : execute code (write [] [] (by decide)) three 3 = .outOfGas := by kernel_rfl
example : execute code (verify [0x11, 0x22] 0) three 3 = .outOfGas := by kernel_rfl

-- 4. what approve_needs_two leaves out: two equal slots, one signer
def twice : Storage := putKey three 1 (k 0x11)
example : (match execute code (verify [0x11]) twice enough with | .approve 3 _ => true | _ => false) = true := by decide +kernel

end Vault
