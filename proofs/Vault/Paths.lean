import Vault.Blocks
import Vault.Bytes
/-
All paths through the vault put together: `outcome` says what the code does, `runs` proves it for every call, storage and
gas. Nothing here has to be trusted.
-/
namespace Vault

abbrev w (n : Nat) : Word := BitVec.ofNat 256 n

/-! ## The claim in memory -/

def claimOf (a b : Word) : Bytes :=
  40 :: 40 :: ((List.range 32).map (byteAt a) ++ (List.range 32).map (byteAt b) ++ List.replicate 16 0)

theorem claimOf_clean {a b : Word} (h : TailZero b) : claimOf a b = 40 :: 40 :: (keyOf a b ++ List.replicate 40 0) := by
  have : (List.range 32).map (byteAt b) = (List.range 8).map (byteAt b) ++ List.replicate 24 0 := by
    apply ext_get (n := 32) (by simp) (by simp)
    intro i hi
    by_cases h8 : i < 8
    · simp [hi, h8]
    · have : i - 8 < 24 := by omega
      simp only [List.getElem?_append, List.length_map, List.length_range, h8, ite_false, List.getElem?_map,
        List.getElem?_range hi, List.getElem?_replicate, this, ite_true, Option.map_some]
      rw [h i (by omega) hi]
  unfold claimOf keyOf
  rw [this, show List.replicate 40 (0 : Byte) = List.replicate 24 0 ++ List.replicate 16 0 by decide]
  simp only [List.append_assoc]

theorem header_init : Header (mstore (fun _ => 0) 0 (0x2828#256 <<< 240)) where
  len1 := by decide
  len2 := by decide
  zero i h _ := by
    have : ¬ (0 ≤ i ∧ i < 0 + 32) := by omega
    simp only [mstore, this, ite_false]

theorem withKey_at (m : Memory) (a b : Word) (i : Nat) : withKey m a b i =
    if 34 ≤ i ∧ i < 66 then byteAt b (i - 34) else if 2 ≤ i ∧ i < 34 then byteAt a (i - 2) else m i := rfl

theorem header_withKey {m : Memory} (h : Header m) (a b : Word) : Header (withKey m a b) where
  len1 := by simp [withKey_at, h.len1]
  len2 := by simp [withKey_at, h.len2]
  zero i h1 h2 := by
    have n1 : ¬ (34 ≤ i ∧ i < 66) := by omega
    have n2 : ¬ (2 ≤ i ∧ i < 34) := by omega
    simp only [withKey_at, n1, n2, ite_false, h.zero i h1 h2]

theorem slice_withKey {m : Memory} (h : Header m) (a b : Word) : slice (withKey m a b) 0 82 = claimOf a b := by
  apply ext_get (n := 82) (by simp [slice]) (by simp [claimOf])
  intro i hi
  have l : (slice (withKey m a b) 0 82)[i]? = some (withKey m a b i) := by simp [slice, hi]
  rw [l]
  match i with
  | 0 => simp [claimOf, (header_withKey h a b).len1]
  | 1 => simp [claimOf, (header_withKey h a b).len2]
  | j + 2 =>
    simp only [claimOf, List.getElem?_cons_succ, List.getElem?_append, List.length_append, List.length_map, List.length_range]
    by_cases h1 : j < 32
    · have n1 : ¬ (34 ≤ j + 2 ∧ j + 2 < 66) := by omega
      have n2 : 2 ≤ j + 2 ∧ j + 2 < 34 := by omega
      have n3 : j < 32 + 32 := by omega
      rw [withKey_at, ite_eq_right n1, ite_eq_left n2, ite_eq_left n3, ite_eq_left h1]
      simp [h1]
    · by_cases h2 : j < 64
      · have n1 : 34 ≤ j + 2 ∧ j + 2 < 66 := by omega
        have n3 : j < 32 + 32 := by omega
        have n4 : j - 32 < 32 := by omega
        have n5 : j + 2 - 34 = j - 32 := by omega
        rw [withKey_at, ite_eq_left n1, ite_eq_left n3, ite_eq_right h1, n5]
        simp [n4]
      · have n3 : ¬ j < 32 + 32 := by omega
        have n4 : j - (32 + 32) < 16 := by omega
        rw [(header_withKey h a b).zero (j + 2) (by omega) hi]
        rw [ite_eq_right n3, List.getElem?_replicate, ite_eq_left n4]

theorem asks_withKey {m : Memory} (h : Header m) (tx : FrameTx) (a b : Word) :
    asks tx (withKey m a b) = hasClaim tx LEAN (claimOf a b) := by
  rw [asks, slice_withKey h]

theorem mload_key1 (m : Memory) (a b : Word) : mload (withKey m a b) 2 = a := by
  apply mload_congr; intro i hi
  have n1 : ¬ (34 ≤ 2 + i ∧ 2 + i < 66) := by omega
  have n2 : 2 ≤ 2 + i ∧ 2 + i < 34 := by omega
  have n3 : 2 + i - 2 = i := by omega
  simp only [withKey_at, n1, n2, n3, ite_false, ite_true, and_self]

theorem mload_key2 (m : Memory) (a b : Word) : mload (withKey m a b) 34 = b := by
  apply mload_congr; intro i hi
  have n1 : 34 ≤ 34 + i ∧ 34 + i < 66 := by omega
  have n3 : 34 + i - 34 = i := by omega
  simp only [withKey_at, n1, n3, ite_true, and_self]

/-! ## Small facts about the stack words -/

theorem flag_ne_zero {p : Prop} [Decidable p] : flag (decide p) ≠ 0 ↔ p := by
  by_cases h : p <;> simp [flag, h]

theorem flag_eq_zero {b : Bool} : flag b = 0 ↔ b = false := by cases b <;> simp [flag]

theorem flag_sum (x y z : Bool) : (1#256).toNat < (flag x + flag y + flag z).toNat ↔ 2 ≤ x.toNat + y.toNat + z.toNat := by
  revert x y z; decide

theorem same_words {a b x y : Word} : (b ^^^ y) ||| (a ^^^ x) = 0 ↔ a = x ∧ b = y := by
  rw [show (0 : Word) = 0#256 from rfl, BitVec.or_eq_zero_iff, BitVec.xor_eq_zero_iff, BitVec.xor_eq_zero_iff]
  exact And.comm

theorem addr_eq {a b : Addr} : a.setWidth 256 = b.setWidth 256 ↔ a = b := by
  constructor
  · intro h
    apply BitVec.eq_of_toNat_eq
    have := congrArg BitVec.toNat h
    simp only [BitVec.toNat_setWidth] at this
    have := a.isLt; have := b.isLt
    omega
  · rintro rfl; rfl

/-! ## What the code does -/

/-- Slot `i` holds a claim that this transaction proves. -/
def counts (tx : FrameTx) (sto : Storage) (i : Nat) : Bool := hasClaim tx LEAN (claimOf (sto (w (2 * i))) (sto (w (2 * i + 1))))

/-- The two words of the new key are the two words of slot `i`. -/
def sameAs (c : Call) (sto : Storage) (i : Nat) : Prop := dataWord c 1 = sto (w (2 * i)) ∧ dataWord c 33 = sto (w (2 * i + 1))
instance (c sto i) : Decidable (sameAs c sto i) := inferInstanceAs (Decidable (_ ∧ _))

def slotWord (c : Call) : Word := (dataWord c 0 >>> 248) <<< 1
def written (c : Call) (sto : Storage) : Storage :=
  sstore (sstore sto (slotWord c) (dataWord c 1)) (1 + slotWord c) (dataWord c 33)

def onVerify (c : Call) (tx : FrameTx) (f : Frame) (sto : Storage) : Outcome :=
  if 2 ≤ (counts tx sto 0).toNat + (counts tx sto 1).toNat + (counts tx sto 2).toNat then
    match approval tx f c.address c.static 3 with
    | .granted => .approve 3 sto
    | .reverts => .revert
    | .halts => .halt
  else .revert

def onFrame (c : Call) (sto : Storage) : Outcome :=
  match c.tx with
  | none => .halt
  | some tx => match tx.frames[tx.current.val]? with
    | none => .halt
    | some f => if f.mode = 1 then onVerify c tx f sto else .stop sto

def onReplace (c : Call) (sto : Storage) : Outcome :=
  if c.data.length ≠ 41 then .revert
  else if 2 < (dataWord c 0 >>> 248).toNat then .revert
  else match c.tx with
    | none => .halt
    | some tx =>
      if hasClaim tx LEAN (claimOf (dataWord c 1) (dataWord c 33)) = false then .revert
      else if sameAs c sto 0 ∨ sameAs c sto 1 ∨ sameAs c sto 2 then .revert
      else if c.static then .halt
      else .stop (written c sto)

def outcome (c : Call) (sto : Storage) : Outcome :=
  if c.caller = 0xaa#160 then onFrame c sto
  else if c.caller = c.address then onReplace c sto
  else .stop sto

/-! ## Putting the blocks together -/

/-- From `s` the run ends with `o` after at most `k` instructions. -/
def Ends (c : Call) (s : State) (o : Outcome) (k : Nat) : Prop := ∀ n, run code c (n + k) s = o

theorem Ends.block {c s s' o j k} (e : Ends c s' o k) (h : ∀ n, run code c (n + j) s = run code c n s') : Ends c s o (k + j) :=
  fun n => by rw [← Nat.add_assoc, h, e]

theorem run_jumpi (c : Call) (n pc : Nat) (d x : Word) (m : Memory) (sto : Storage)
    (h : decode (code.getD pc 0) = .jumpi) (hd : (jumpdests code 0 0).contains d.toNat = true) :
    run code c (n + 1) ⟨pc, [d, x], m, sto⟩ =
      if x = 0 then run code c n ⟨pc + 1, [], m, sto⟩ else run code c n ⟨d.toNat, [], m, sto⟩ := by
  simp only [run, step, h, jumpTo, hd, State.next]
  by_cases hx : x = 0
  · rw [ite_eq_left hx, ite_eq_left hx]; rfl
  · rw [ite_eq_right hx, ite_eq_right hx]; rfl

theorem Ends.jump {c pc t d x m sto o k} (hx : x ≠ 0) (h : decode (code.getD pc 0) = .jumpi)
    (hd : d.toNat = t ∧ (jumpdests code 0 0).contains t = true) (e : Ends c ⟨t, [], m, sto⟩ o k) :
    Ends c ⟨pc, [d, x], m, sto⟩ o (k + 1) := by
  obtain ⟨rfl, hd⟩ := hd
  exact e.block fun n => by rw [run_jumpi c n pc d x m sto h hd, ite_eq_right hx]

theorem Ends.fall {c pc d x m sto o k} (hx : x = 0) (h : decode (code.getD pc 0) = .jumpi)
    (hd : (jumpdests code 0 0).contains d.toNat = true) (e : Ends c ⟨pc + 1, [], m, sto⟩ o k) :
    Ends c ⟨pc, [d, x], m, sto⟩ o (k + 1) :=
  e.block fun n => by rw [run_jumpi c n pc d x m sto h hd, ite_eq_left hx]

theorem ends_fail (c m sto) : Ends c ⟨0x65, [], m, sto⟩ .revert 4 := fun n => block_fail c n m sto

theorem ends_approve (c : Call) (tx : FrameTx) (f : Frame) (m sto) (htx : c.tx = some tx)
    (hf : tx.frames[tx.current.val]? = some f) :
    Ends c ⟨0x69, [], m, sto⟩ (match approval tx f c.address c.static 3 with
      | .granted => .approve 3 sto | .reverts => .revert | .halts => .halt) 5 := by
  have h : ∀ n, run code c (n + 1) ⟨0x6e, [0, 0, 3], m, sto⟩ = (match approval tx f c.address c.static 3 with
      | .granted => .approve 3 sto | .reverts => .revert | .halts => .halt) := by
    intro n
    have d : decode (code.getD 0x6e 0) = .approve := by decide
    have t : (3 : Word).toNat = 3 := rfl
    simp only [run, step, d, htx, hf, t]
    cases approval tx f c.address c.static 3 <;> rfl
  exact Ends.block (k := 1) (j := 4) h (fun n => block_approve c n m sto)

theorem ends_verify (c : Call) (tx : FrameTx) (f : Frame) (m sto) (hm : Header m) (htx : c.tx = some tx)
    (hf : tx.frames[tx.current.val]? = some f) : ∃ k, k ≤ 48 ∧ Ends c ⟨0x24, [], m, sto⟩ (onVerify c tx f sto) k := by
  have b := fun n => block_verify c tx n m sto
  have hc : { c with tx := some tx } = c := by rw [← htx]
  simp only [hc] at b
  have h1 := header_withKey hm (sto 0) (sto 1)
  have h2 := header_withKey h1 (sto 2) (sto 3)
  have a0 : asks tx (withKey m (sto 0) (sto 1)) = counts tx sto 0 := asks_withKey hm tx _ _
  have a1 : asks tx (withKey (withKey m (sto 0) (sto 1)) (sto 2) (sto 3)) = counts tx sto 1 := asks_withKey h1 tx _ _
  have a2 : asks tx (withKey (withKey (withKey m (sto 0) (sto 1)) (sto 2) (sto 3)) (sto 4) (sto 5)) = counts tx sto 2 :=
    asks_withKey h2 tx _ _
  rw [a0, a1, a2] at b
  unfold onVerify
  by_cases h : 2 ≤ (counts tx sto 0).toNat + (counts tx sto 1).toNat + (counts tx sto 2).toNat
  · rw [ite_eq_left h]
    refine ⟨_, ?_, Ends.block (Ends.jump (flag_ne_zero.2 ((flag_sum _ _ _).2 (by omega))) (by decide) (by decide)
      (ends_approve c tx f _ sto htx hf)) b⟩
    decide
  · rw [ite_eq_right h]
    refine ⟨_, ?_, Ends.block (Ends.fall (flag_eq_zero.2 (decide_eq_false fun hh => h (by have := (flag_sum _ _ _).1 hh; omega)))
      (by decide) (by decide) (ends_fail c _ sto)) b⟩
    decide

theorem ends_frame (c : Call) (m sto) (hm : Header m) : ∃ k, k ≤ 62 ∧ Ends c ⟨0x16, [], m, sto⟩ (onFrame c sto) k := by
  unfold onFrame
  match htx : c.tx with
  | none =>
    refine ⟨4, by decide, fun n => ?_⟩
    have hc : { c with tx := none } = c := by rw [← htx]
    have := block_frame_none c n m sto
    rwa [hc] at this
  | some tx =>
    have hc : { c with tx := some tx } = c := by rw [← htx]
    have b := fun n => block_frame c tx n m sto
    simp only [hc] at b
    have i1 : (BitVec.ofNat 256 tx.current.val).toNat = tx.current.val := by
      rw [BitVec.toNat_ofNat]; exact Nat.mod_eq_of_lt (by have := tx.current.isLt; omega)
    have d : decode (code.getD 0x1c 0) = .frameparam := by decide
    have t : (2 : Word).toNat = 2 := rfl
    match hf : tx.frames[tx.current.val]? with
    | none =>
      simp only [hf]
      refine ⟨1 + 4, by decide, Ends.block (fun n => ?_) b⟩
      simp only [run, step, d, htx, i1, t, hf, ite_true]
    | some f =>
      have b2 : ∀ n, run code c (n + 1) ⟨0x1c, [BitVec.ofNat 256 tx.current.val, 2], m, sto⟩ =
          run code c n ⟨0x1d, [BitVec.ofNat 256 f.mode.val], m, sto⟩ := by
        intro n
        simp only [run, step, d, htx, i1, t, hf, ite_true, State.next]
        rfl
      have b3 := fun n => block_mode c n m sto (BitVec.ofNat 256 f.mode.val)
      have hmode : 1#256 = BitVec.ofNat 256 f.mode.val ↔ f.mode = 1 := by
        have := f.mode; revert this; intro _; generalize f.mode = x; revert x; decide
      by_cases h : f.mode = 1
      · simp only [hf, ite_eq_left h]
        obtain ⟨k, hk, e⟩ := ends_verify c tx f m sto hm htx hf
        refine ⟨_, ?_, Ends.block (Ends.block (Ends.block (Ends.jump (flag_ne_zero.2 (hmode.2 h)) (by decide) (by decide) e) b3) b2) b⟩
        omega
      · simp only [hf, ite_eq_right h]
        refine ⟨_, ?_, Ends.block (Ends.block (Ends.block (Ends.fall (flag_eq_zero.2 (decide_eq_false fun hh => h (hmode.1 hh)))
          (by decide) (by decide) (k := 1) (fun n => block_not_verify c n m sto)) b3) b2) b⟩
        decide

theorem size_word (c : Call) : 41#256 ^^^ BitVec.ofNat 256 c.data.length = 0 ↔ c.data.length = 41 := by
  rw [show (0 : Word) = 0#256 from rfl, BitVec.xor_eq_zero_iff]
  constructor
  · intro h
    have := congrArg BitVec.toNat h
    rw [BitVec.toNat_ofNat, BitVec.toNat_ofNat, Nat.mod_eq_of_lt c.dataSize] at this
    omega
  · intro h; rw [h]

theorem ends_write (c : Call) (m sto) (h1 : mload m 2 = dataWord c 1) (h2 : mload m 34 = dataWord c 33) :
    ∃ k, k ≤ 17 ∧ Ends c ⟨0xd1, [], m, sto⟩ (if c.static then .halt else .stop (written c sto)) k := by
  match hs : c.static with
  | true =>
    have hc : { c with static := true } = c := by rw [← hs]
    refine ⟨10, by decide, fun n => ?_⟩
    have := block_write_static c n m sto
    rwa [hc] at this
  | false =>
    have hc : { c with static := false } = c := by rw [← hs]
    refine ⟨17, by decide, fun n => ?_⟩
    have := block_write c n m sto
    rw [hc, h1, h2] at this
    exact this

theorem ends_replace (c : Call) (m sto) (hm : Header m) :
    ∃ k, k ≤ 100 ∧ Ends c ⟨0x6f, [], m, sto⟩ (onReplace c sto) k := by
  unfold onReplace
  have b := fun n => block_size c n m sto
  by_cases hl : c.data.length = 41
  case neg =>
    rw [ite_eq_left hl]
    refine ⟨_, ?_, Ends.block (Ends.jump (fun h => hl ((size_word c).1 h)) (by decide) (by decide) (ends_fail c _ sto)) b⟩
    decide
  rw [ite_eq_right (not_not_intro hl)]
  have b1 := fun n => block_slot c n m sto
  by_cases hs : 2 < (dataWord c 0 >>> 248).toNat
  · rw [ite_eq_left hs]
    refine ⟨_, ?_, Ends.block (Ends.fall ((size_word c).2 hl) (by decide) (by decide)
      (Ends.block (Ends.jump (flag_ne_zero.2 hs) (by decide) (by decide) (ends_fail c _ sto)) b1)) b⟩
    decide
  rw [ite_eq_right hs]
  suffices ∃ k, k ≤ 80 ∧ Ends c ⟨0x82, [], m, sto⟩ (match c.tx with
    | none => .halt
    | some tx =>
      if hasClaim tx LEAN (claimOf (dataWord c 1) (dataWord c 33)) = false then .revert
      else if sameAs c sto 0 ∨ sameAs c sto 1 ∨ sameAs c sto 2 then .revert
      else if c.static then .halt
      else .stop (written c sto)) k by
    obtain ⟨k, hk, e⟩ := this
    refine ⟨_, ?_, Ends.block (Ends.fall ((size_word c).2 hl) (by decide) (by decide)
      (Ends.block (Ends.fall (flag_eq_zero.2 (decide_eq_false hs)) (by decide) (by decide) e) b1)) b⟩
    omega
  match htx : c.tx with
  | none =>
    refine ⟨12, by decide, fun n => ?_⟩
    have hc : { c with tx := none } = c := by rw [← htx]
    have := block_signed_none c n m sto
    rwa [hc] at this
  | some tx =>
    have hc : { c with tx := some tx } = c := by rw [← htx]
    have b2 := fun n => block_signed c tx n m sto
    simp only [hc, asks_withKey hm] at b2
    have l1 := mload_key1 m (dataWord c 1) (dataWord c 33)
    have l2 := mload_key2 m (dataWord c 1) (dataWord c 33)
    generalize withKey m (dataWord c 1) (dataWord c 33) = m' at b2 l1 l2
    by_cases hsig : hasClaim tx LEAN (claimOf (dataWord c 1) (dataWord c 33)) = false
    · simp only [ite_eq_left hsig]
      refine ⟨_, ?_, Ends.block (Ends.jump (flag_ne_zero.2 (flag_eq_zero.2 hsig)) (by decide) (by decide) (ends_fail c _ sto)) b2⟩
      decide
    simp only [ite_eq_right hsig]
    have d0 := fun n => block_differs0 c n m' sto
    have d1 := fun n => block_differs1 c n m' sto
    have d2 := fun n => block_differs2 c n m' sto
    simp only [l1, l2, same_words] at d0 d1 d2
    have go : ∀ {o k}, k ≤ 61 → Ends c ⟨0x99, [], m', sto⟩ o k → ∃ k, k ≤ 80 ∧ Ends c ⟨0x82, [], m, sto⟩ o k := by
      intro o k hk e
      refine ⟨_, ?_, Ends.block (Ends.fall (flag_eq_zero.2 (decide_eq_false fun h => hsig (flag_eq_zero.1 h))) (by decide) (by decide) e) b2⟩
      omega
    by_cases e0 : sameAs c sto 0
    · rw [ite_eq_left (Or.inl e0)]
      exact go (by decide) (Ends.block (Ends.jump (flag_ne_zero.2 e0) (by decide) (by decide) (ends_fail c _ sto)) d0)
    have f0 := fun {o k} => Ends.fall (c := c) (pc := 0xaa) (d := 0x65) (m := m') (sto := sto) (o := o) (k := k)
      (flag_eq_zero.2 (decide_eq_false e0)) (by decide) (by decide)
    by_cases e1 : sameAs c sto 1
    · rw [ite_eq_left (Or.inr (Or.inl e1))]
      exact go (by decide) (Ends.block (f0 (Ends.block (Ends.jump (flag_ne_zero.2 e1) (by decide) (by decide) (ends_fail c _ sto)) d1)) d0)
    have f1 := fun {o k} => Ends.fall (c := c) (pc := 0xbd) (d := 0x65) (m := m') (sto := sto) (o := o) (k := k)
      (flag_eq_zero.2 (decide_eq_false e1)) (by decide) (by decide)
    by_cases e2 : sameAs c sto 2
    · rw [ite_eq_left (Or.inr (Or.inr e2))]
      exact go (by decide) (Ends.block (f0 (Ends.block (f1 (Ends.block (Ends.jump (flag_ne_zero.2 e2) (by decide) (by decide)
        (ends_fail c _ sto)) d2)) d1)) d0)
    have f2 := fun {o k} => Ends.fall (c := c) (pc := 0xd0) (d := 0x65) (m := m') (sto := sto) (o := o) (k := k)
      (flag_eq_zero.2 (decide_eq_false e2)) (by decide) (by decide)
    rw [ite_eq_right (by rintro (h | h | h) <;> contradiction)]
    obtain ⟨k, hk, e⟩ := ends_write c m' sto l1 l2
    exact go (by omega) (Ends.block (f0 (Ends.block (f1 (Ends.block (f2 e) d2)) d1)) d0)

/-- Gas for this many instructions is always enough. -/
def enough : Nat := 166

theorem ends (c : Call) (sto : Storage) : ∃ k, k ≤ enough ∧ Ends c ⟨0, [], fun _ => 0, sto⟩ (outcome c sto) k := by
  have b := fun n => block_entry c n (fun _ => 0) sto
  have hm := header_init
  generalize mstore (fun _ => 0) 0 (0x2828#256 <<< 240) = m at b hm
  have ep : 0xaa#256 = c.caller.setWidth 256 ↔ c.caller = 0xaa#160 := by
    rw [show 0xaa#256 = (0xaa#160 : Addr).setWidth 256 by decide, addr_eq]; exact eq_comm
  have self : c.address.setWidth 256 = c.caller.setWidth 256 ↔ c.caller = c.address := by rw [addr_eq]; exact eq_comm
  unfold outcome enough
  by_cases h1 : c.caller = 0xaa#160
  · rw [ite_eq_left h1]
    obtain ⟨k, hk, e⟩ := ends_frame c m sto hm
    exact ⟨_, by omega, Ends.block (Ends.jump (flag_ne_zero.2 (ep.2 h1)) (by decide) (by decide) e) b⟩
  rw [ite_eq_right h1]
  have b1 := fun n => block_self c n m sto
  by_cases h2 : c.caller = c.address
  · rw [ite_eq_left h2]
    obtain ⟨k, hk, e⟩ := ends_replace c m sto hm
    exact ⟨_, by omega, Ends.block (Ends.fall (flag_eq_zero.2 (decide_eq_false fun h => h1 (ep.1 h))) (by decide) (by decide)
      (Ends.block (Ends.jump (flag_ne_zero.2 (self.2 h2)) (by decide) (by decide) e) b1)) b⟩
  · rw [ite_eq_right h2]
    refine ⟨_, ?_, Ends.block (Ends.fall (flag_eq_zero.2 (decide_eq_false fun h => h1 (ep.1 h))) (by decide) (by decide)
      (Ends.block (Ends.fall (flag_eq_zero.2 (decide_eq_false fun h => h2 (self.1 h))) (by decide) (by decide)
        (k := 1) (fun n => block_other c n m sto)) b1)) b⟩
    decide

/-- Less gas: the run is the same or ends out of gas. -/
theorem run_mono (code : Bytes) (c : Call) (g : Nat) (s : State) :
    run code c g s = .outOfGas ∨ ∀ k, run code c (g + k) s = run code c g s := by
  induction g generalizing s with
  | zero => exact Or.inl rfl
  | succ g ih =>
    cases h : step code c s with
    | done o => right; intro k; rw [show g + 1 + k = (g + k) + 1 by omega]; simp only [run, h]
    | go s' =>
      rcases ih s' with e | e
      · left; simp only [run, h]; exact e
      · right; intro k; rw [show g + 1 + k = (g + k) + 1 by omega]; simp only [run, h]; exact e k

theorem runs_enough (c : Call) (sto : Storage) {gas : Nat} (h : enough ≤ gas) : execute code c sto gas = outcome c sto := by
  obtain ⟨k, hk, e⟩ := ends c sto
  have := e (gas - k)
  rwa [Nat.sub_add_cancel (by omega)] at this

theorem runs (c : Call) (sto : Storage) (gas : Nat) :
    execute code c sto gas = .outOfGas ∨ execute code c sto gas = outcome c sto := by
  rcases run_mono code c gas ⟨0, [], fun _ => 0, sto⟩ with e | e
  · exact Or.inl e
  · right
    rw [← runs_enough c sto (gas := gas + enough) (by omega)]
    exact (e enough).symm

end Vault
