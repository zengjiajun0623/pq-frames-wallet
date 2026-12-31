import Vault.Theorems
import Vault.MutantCode
/-
Do the theorems have teeth? Here they are written as properties of any code. The vault's bytes have them; each broken
version of the vault loses one, with the input that shows it.
-/
namespace Vault
set_option maxRecDepth 100000

def ApproveNeedsTwo (code : Bytes) : Prop :=
  ∀ (c : Call) (sto sto' : Storage) (gas scope : Nat), (∀ i, i < 3 → Clean sto i) →
    execute code c sto gas = .approve scope sto' →
    scope = 3 ∧ sto' = sto ∧ c.caller = ENTRY_POINT ∧
    ∃ tx f, c.tx = some tx ∧ tx.frames[tx.current.val]? = some f ∧ f.mode = 1 ∧
      ∃ i j, i < j ∧ j < 3 ∧ Signed tx (key sto i) ∧ Signed tx (key sto j)

def TwoKeysApprove (code : Bytes) : Prop :=
  ∀ (c : Call) (sto : Storage) (gas : Nat) (tx : FrameTx) (f : Frame) (i j : Nat), (∀ i, i < 3 → Clean sto i) →
    enough ≤ gas → c.caller = ENTRY_POINT → c.tx = some tx → tx.frames[tx.current.val]? = some f → f.mode = 1 →
    ProtocolAllows c tx f → i < j → j < 3 → Signed tx (key sto i) → Signed tx (key sto j) →
    execute code c sto gas = .approve 3 sto

def ChangeMeans (code : Bytes) : Prop :=
  ∀ (c : Call) (sto : Storage) (gas : Nat), (execute code c sto gas).storage sto ≠ sto →
    c.caller = c.address ∧ c.caller ≠ ENTRY_POINT ∧
    ∃ tx s k, c.tx = some tx ∧ s < 3 ∧ c.data = BitVec.ofNat 8 s :: k ∧ k.length = 40 ∧ c.static = false ∧
      Signed tx k ∧ (∀ i, i < 3 → Clean sto i → key sto i ≠ k) ∧
      execute code c sto gas = .stop (putKey sto s k)

def KeepsGood (code : Bytes) : Prop :=
  ∀ (sto : Storage) (c : Call) (gas : Nat), Good sto → Good ((execute code c sto gas).storage sto)

def NoOtherDoor (code : Bytes) : Prop :=
  ∀ (c : Call) (sto : Storage) (gas : Nat) (op : Byte), execute code c sto gas ≠ .unsupported op

theorem the_vault_has_them : ApproveNeedsTwo code ∧ TwoKeysApprove code ∧ ChangeMeans code ∧ KeepsGood code ∧ NoOtherDoor code :=
  ⟨fun _ _ _ _ _ h e => approve_needs_two h e,
   fun _ _ _ _ _ _ _ h g a b d e p x y s t => two_keys_approve h g a b d e p x y s t,
   fun _ _ _ h => change_means h, fun _ c g h => good_call h c g, no_other_door⟩

/-! ## The scene: an account with the keys 11.., 22.., 33.. -/

def k (b : Byte) : Bytes := List.replicate 40 b
def three : Storage := putKey (putKey (putKey (fun _ => 0) 0 (k 0x11)) 1 (k 0x22)) 2 (k 0x33)
def me : Addr := 0xabc#160
def proofBy (verifier : Addr) (b : Byte) : Frame :=
  { mode := 3, flags := 0, target := some verifier, data := 40 :: 40 :: (k b ++ List.replicate 40 0) }
def txOf (verifier : Addr) (signers : List Byte) (last : Frame) : FrameTx :=
  { sender := me, frames := signers.map (proofBy verifier) ++ [last], current := Fin.ofNat 64 signers.length, sigHash := Vector.replicate 40 0x77,
    senderApproved := false, payerSet := false, covers := true, nonceMax := false }
def approveFrame (mode : Fin 4) : Frame := { mode, flags := 3, target := none, data := [] }
/-- The frame that approves, in a transaction signed by these keys. -/
def verify (signers : List Byte) (mode : Fin 4 := 1) (verifier : Addr := LEANSPHINCS_VERIFIER) : Call :=
  { address := me, caller := ENTRY_POINT, value := 0, data := [], dataSize := by simp, static := false,
    tx := some (txOf verifier signers (approveFrame mode)) }
/-- A call of the account with this data, in a transaction signed by these keys. -/
def write (signers : List Byte) (data : Bytes) (h : data.length < 2 ^ 256) (caller : Addr := me) : Call :=
  { address := me, caller, value := 0, data, dataSize := h, static := false,
    tx := some (txOf LEANSPHINCS_VERIFIER signers { mode := 2, flags := 0, target := none, data }) }

theorem three_clean : ∀ i, i < 3 → Clean three i := by
  have h : ∀ (i : Fin 3) (j : Fin 32), 8 ≤ j.val → byteAt (three (w (2 * i.val + 1))) j.val = 0 := by decide
  exact fun i hi j h1 h2 => h ⟨i, hi⟩ ⟨j, h2⟩ h1

theorem three_good : Good three where
  clean := three_clean
  nonzero := by
    have h : ∀ i : Fin 3, (key three i.val).any (· != 0) = true := by decide
    exact fun i hi => h ⟨i, hi⟩
  different := by
    have h : ∀ i j : Fin 3, i ≠ j → key three i.val ≠ key three j.val := by decide
    exact fun i j hi hj hij => h ⟨i, hi⟩ ⟨j, hj⟩ (fun e => hij (congrArg Fin.val e))

/-- Fewer than two slots of the scene signed. -/
theorem not_two {tx : FrameTx} (h : ¬ 2 ≤ (counts tx three 0).toNat + (counts tx three 1).toNat + (counts tx three 2).toNat) :
    ¬ ∃ i j, i < j ∧ j < 3 ∧ Signed tx (key three i) ∧ Signed tx (key three j) := by
  rintro ⟨i, j, h1, h2, a, b⟩
  exact h ((two_slots (counts tx three)).2 ⟨i, j, h1, h2, (counts_iff tx (three_clean i (by omega))).2 a, (counts_iff tx (three_clean j h2)).2 b⟩)

theorem breaks_approve {m : Bytes} {c : Call} {tx : FrameTx} (e : execute m c three 200 = .approve 3 three) (htx : c.tx = some tx)
    (h : ¬ 2 ≤ (counts tx three 0).toNat + (counts tx three 1).toNat + (counts tx three 2).toNat) : ¬ ApproveNeedsTwo m := by
  intro p
  obtain ⟨_, _, _, tx', _, a, _, _, b⟩ := p _ _ _ _ _ three_clean e
  rw [htx] at a; injection a with a; subst a
  exact not_two h b

theorem oneKey : ¬ ApproveNeedsTwo Mutant.oneKey :=
  breaks_approve (c := verify [0x11]) (by kernel_rfl) rfl (by decide)
theorem slotTwice : ¬ ApproveNeedsTwo Mutant.slotTwice :=
  breaks_approve (c := verify [0x22]) (by kernel_rfl) rfl (by decide)
theorem otherVerifier : ¬ ApproveNeedsTwo Mutant.otherVerifier :=
  breaks_approve (c := verify [0x11, 0x22] 1 0x81a1#160) (by kernel_rfl) rfl (by decide)
theorem anyFrame : ¬ ApproveNeedsTwo Mutant.anyFrame := by
  intro p
  have e : execute Mutant.anyFrame (verify [0x11, 0x22] 0) three 200 = .approve 3 three := by kernel_rfl
  obtain ⟨_, _, _, tx, f, a, b, d, _⟩ := p _ _ _ _ _ three_clean e
  injection a with a; subst a
  injection b with b; subst b
  exact absurd d (by decide)

theorem allThree : ¬ TwoKeysApprove Mutant.allThree := by
  intro p
  have s : ∀ i, i < 2 → Signed (txOf LEANSPHINCS_VERIFIER [0x11, 0x22] (approveFrame 1)) (key three i) := by
    intro i hi
    have h : ∀ i : Fin 2, counts (txOf LEANSPHINCS_VERIFIER [0x11, 0x22] (approveFrame 1)) three i.val = true := by decide
    exact (counts_iff _ (three_clean i (by omega))).1 (h ⟨i, hi⟩)
  have := p (verify [0x11, 0x22]) three 200 _ (approveFrame 1) 0 1 three_clean (by decide) rfl rfl rfl rfl
    ⟨rfl, rfl, rfl, ⟨rfl, rfl⟩, rfl, rfl⟩ (by decide) (by decide) (s 0 (by decide)) (s 1 (by decide))
  rw [show execute Mutant.allThree (verify [0x11, 0x22]) three 200 = .revert by kernel_rfl] at this
  cases this

/-- The storage after the call is not the storage before: they differ in word `x`. -/
theorem changed {o : Outcome} {sto : Storage} (x : Word) (h : o.storage sto x ≠ sto x) : o.storage sto ≠ sto :=
  fun e => h (congrFun e x)

theorem anybody : ¬ ChangeMeans Mutant.anybody := by
  intro p
  have := (p (write [0x99] (0 :: k 0x99) (by decide) 0xbad#160) three 200 (changed 0 (by decide))).1
  exact absurd this (by decide)

theorem unsigned : ¬ ChangeMeans Mutant.unsigned := by
  intro p
  obtain ⟨_, _, tx, s, k', a, _, d, _, _, sg, _⟩ := p (write [0x11, 0x22] (0 :: k 0x99) (by decide)) three 200 (changed 0 (by decide))
  injection a with a; subst a
  injection d with _ d; subst d
  have : key (putKey three 0 (k 0x99)) 0 = k 0x99 := (putKey_same three (by decide) (by decide)).1
  rw [← this] at sg
  have := (counts_iff _ (putKey_same three (s := 0) (by decide) (k := k 0x99) (by decide)).2).2 sg
  exact absurd this (by decide)

theorem fourthSlot : ¬ ChangeMeans Mutant.fourthSlot := by
  intro p
  obtain ⟨_, _, tx, s, k', _, h, d, _⟩ := p (write [0x11, 0x22, 0x99] (3 :: k 0x99) (by decide)) three 200 (changed 6 (by decide))
  injection d with d _
  have : s = 0 ∨ s = 1 ∨ s = 2 := by omega
  rcases this with rfl | rfl | rfl <;> exact absurd d (by decide)

theorem anyLength : ¬ ChangeMeans Mutant.anyLength := by
  intro p
  obtain ⟨_, _, tx, s, k', _, _, d, l, _⟩ := p (write [0x11, 0x22, 0x99] (0 :: (k 0x99 ++ [0])) (by decide)) three 200 (changed 0 (by decide))
  injection d with _ d; subst d
  exact absurd l (by decide)

theorem wrongWord : ¬ ChangeMeans Mutant.wrongWord := by
  intro p
  obtain ⟨_, _, tx, s, k', _, h, d, _, _, _, _, e⟩ := p (write [0x11, 0x22, 0x99] (0 :: k 0x99) (by decide)) three 200 (changed 0 (by decide))
  injection d with d1 d2; subst d2
  have : s = 0 ∨ s = 1 ∨ s = 2 := by omega
  rcases this with rfl | rfl | rfl
  · have := congrFun (congrArg (Outcome.storage three) e) 1
    exact absurd this (by decide)
  · exact absurd d1 (by decide)
  · exact absurd d1 (by decide)

theorem duplicate : ¬ KeepsGood Mutant.duplicate := by
  intro p
  have g := p three (write [0x11, 0x22] (0 :: k 0x22) (by decide)) 200 three_good
  exact absurd (g.different 0 1 (by decide) (by decide) (by decide)) (by decide)

theorem door : ¬ NoOtherDoor Mutant.door := fun p =>
  p (write [] [] (by decide) 0xbad#160) three 200 0xf4 (by kernel_rfl)

end Vault
