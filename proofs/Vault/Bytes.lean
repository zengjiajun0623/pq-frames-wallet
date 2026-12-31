import Vault.Evm
/- Facts about bytes, words, memory and claims. Nothing here has to be trusted. -/
namespace Vault

theorem getLsbD_cat (f : Nat → Byte) (n j : Nat) :
    (cat f n).getLsbD j = (decide (j < 8 * n) && (f (n - 1 - j / 8)).getLsbD (j % 8)) := by
  induction n generalizing j with
  | zero => simp [cat]
  | succ n ih =>
    show (cat f n ++ f n).getLsbD j = _
    rw [BitVec.getLsbD_append]
    by_cases h : j < 8
    · have h1 : j / 8 = 0 := by omega
      have h2 : j % 8 = j := by omega
      have h3 : j < 8 * (n + 1) := by omega
      simp [h, h1, h2, h3]
    · have h1 : n - 1 - (j - 8) / 8 = n + 1 - 1 - j / 8 := by omega
      have h2 : (j - 8) % 8 = j % 8 := by omega
      have h3 : (j - 8 < 8 * n) ↔ (j < 8 * (n + 1)) := by omega
      simp only [h, ih, h1, h2, h3, ite_false]

theorem byteAt_wordOf (f : Nat → Byte) {i : Nat} (h : i < 32) : byteAt (wordOf f) i = f i := by
  apply BitVec.eq_of_getLsbD_eq
  intro j hj
  unfold byteAt wordOf
  rw [BitVec.getLsbD_extractLsb', getLsbD_cat]
  have h1 : 8 * (31 - i) + j < 8 * 32 := by omega
  have h2 : 32 - 1 - (8 * (31 - i) + j) / 8 = i := by omega
  have h3 : (8 * (31 - i) + j) % 8 = j := by omega
  simp [hj, h1, h2, h3]

theorem wordOf_byteAt (w : Word) : wordOf (byteAt w) = w := by
  apply BitVec.eq_of_getLsbD_eq
  intro j hj
  unfold byteAt wordOf
  rw [getLsbD_cat, BitVec.getLsbD_extractLsb']
  have h1 : j < 8 * 32 := by omega
  have h2 : j % 8 < 8 := by omega
  have h3 : 8 * (31 - (32 - 1 - j / 8)) + j % 8 = j := by omega
  simp only [h1, h2, h3, decide_true, Bool.true_and]

theorem word_ext {a b : Word} (h : ∀ i, i < 32 → byteAt a i = byteAt b i) : a = b := by
  apply BitVec.eq_of_getLsbD_eq
  intro j hj
  have := congrArg (·.getLsbD (j % 8)) (h (31 - j / 8) (by omega))
  unfold byteAt at this
  simp only [BitVec.getLsbD_extractLsb'] at this
  have h2 : j % 8 < 8 := by omega
  have h3 : 8 * (31 - (31 - j / 8)) + j % 8 = j := by omega
  simpa only [h2, h3, decide_true, Bool.true_and] using this

theorem mload_congr {m : Memory} {a : Nat} {w : Word} (h : ∀ i, i < 32 → m (a + i) = byteAt w i) : mload m a = w := by
  apply word_ext
  intro i hi
  rw [mload, byteAt_wordOf _ hi, h i hi]

/-! ## Keys in two words -/

/-- The 40 bytes in a word and the first 8 bytes of the next. -/
def keyOf (a b : Word) : Bytes := (List.range 32).map (byteAt a) ++ (List.range 8).map (byteAt b)
/-- The other 24 bytes of the second word are zero. -/
def TailZero (b : Word) : Prop := ∀ i, 8 ≤ i → i < 32 → byteAt b i = 0

theorem keyOf_length (a b : Word) : (keyOf a b).length = 40 := by simp [keyOf]

theorem keyOf_get (a b : Word) {i : Nat} (h : i < 40) :
    (keyOf a b)[i]? = some (if i < 32 then byteAt a i else byteAt b (i - 32)) := by
  unfold keyOf
  by_cases h1 : i < 32
  · simp [List.getElem?_append, h1]
  · have : i - 32 < 8 := by omega
    simp [List.getElem?_append, h1, this]

theorem keyOf_inj {a b a' b' : Word} (hb : TailZero b) (hb' : TailZero b') (h : keyOf a b = keyOf a' b') :
    a = a' ∧ b = b' := by
  have g : ∀ i, i < 40 → _ := fun i hi => by
    have := congrArg (·[i]?) h
    simp only [keyOf_get _ _ hi, Option.some.injEq] at this
    exact this
  constructor
  · apply word_ext; intro i hi
    simpa [hi] using g i (by omega)
  · apply word_ext; intro i hi
    by_cases h8 : i < 8
    · have := g (32 + i) (by omega)
      have n32 : ¬ 32 + i < 32 := by omega
      simpa [n32] using this
    · rw [hb i (by omega) hi, hb' i (by omega) hi]

/-! ## The claim in memory -/

/-- Memory as every path of the vault prepares it: two length bytes, room for the key, a zero message. -/
structure Header (m : Memory) : Prop where
  len1 : m 0 = 40
  len2 : m 1 = 40
  zero : ∀ i, 66 ≤ i → i < 82 → m i = 0

theorem ext_get {l l' : Bytes} {n : Nat} (h : l.length = n) (h' : l'.length = n)
    (e : ∀ i, i < n → l[i]? = l'[i]?) : l = l' := by
  apply List.ext_getElem?
  intro i
  by_cases hi : i < n
  · exact e i hi
  · rw [List.getElem?_eq_none (by omega), List.getElem?_eq_none (by omega)]

theorem all_zero_iff (k : Bytes) : k.any (· != 0) = false ↔ ∀ x ∈ k, x = 0 := by simp

/-- The claim `40 || 40 || key || zero message` stands for: this key signed this transaction. -/
theorem resolve_zero_msg {k : Bytes} (h : k.length = 40) (nz : k.any (· != 0) = true) (sig : Vector Byte 40) :
    claimLength (40 :: 40 :: (k ++ List.replicate 40 0)) = some 82 ∧
    resolveClaim (40 :: 40 :: (k ++ List.replicate 40 0)) sig.toList = some (40 :: 40 :: (k ++ sig.toList)) := by
  have zl : (List.replicate 40 (0 : Byte)).length = 40 := List.length_replicate
  have za : (List.replicate 40 (0 : Byte)).all (· == 0) = true := by decide
  generalize List.replicate 40 (0 : Byte) = z at zl za
  have e : (40 : Byte).toNat = 40 := rfl
  have t : (k ++ z).take 40 = k := by rw [← h]; exact List.take_left
  have d : (k ++ z).drop 40 = z := by rw [← h]; exact List.drop_left
  have full : (k ++ z).take 80 = k ++ z := List.take_of_length_le (by simp [h, zl])
  have s : sig.toList.take 40 = sig.toList := List.take_of_length_le (by simp)
  have hl : claimLength (40 :: 40 :: (k ++ z)) = some 82 := by
    simp only [claimLength, e, t, nz, List.length_append, h, zl]
    simp
  refine ⟨hl, ?_⟩
  simp only [resolveClaim, hl, e, List.take_succ_cons, List.drop_succ_cons, full, d, t, s, za, Nat.reduceAdd]
  simp

theorem resolve_no_key {k : Bytes} (h : k.length = 40) (z : k.any (· != 0) = false) (t : Bytes) :
    claimLength (40 :: 40 :: (k ++ t)) = none := by
  have e : (40 : Byte).toNat = 40 := rfl
  have tk : (k ++ t).take 40 = k := by rw [← h]; exact List.take_left
  simp only [claimLength, e, tk, z]
  simp

/-- A resolved claim never has a zero key. -/
theorem resolved_key_nonzero {d sig k t : Bytes} (h : k.length = 40)
    (r : resolveClaim d sig = some (40 :: 40 :: (k ++ t))) : k.any (· != 0) = true := by
  match d with
  | [] => simp [resolveClaim, claimLength] at r
  | [_] => simp [resolveClaim, claimLength] at r
  | a :: b :: rest =>
    unfold resolveClaim at r
    split at r
    · rename_i n a' b' rest' hn hd
      injection hd with h1 hd; injection hd with h2 h3
      subst h1 h2 h3
      simp only [claimLength] at hn
      split at hn
      · rename_i hc
        obtain ⟨c1, c2, c3, c4, c5, c6⟩ := hc
        injection hn with hn
        dsimp only at r
        have key : ∃ u, rest.take a.toNat ++ u = k ++ t ∧ a = 40 := by
          split at r
          · injection r with r
            have e1 : 2 + a.toNat = a.toNat + 1 + 1 := by omega
            rw [e1, List.take_succ_cons, List.take_succ_cons] at r
            simp only [List.cons_append, List.cons.injEq] at r
            exact ⟨_, r.2.2, r.1⟩
          · injection r with r
            have e1 : n = (a.toNat + b.toNat) + 1 + 1 := by omega
            rw [e1, List.take_succ_cons, List.take_succ_cons] at r
            simp only [List.cons.injEq] at r
            refine ⟨(rest.drop a.toNat).take b.toNat, ?_, r.1⟩
            rw [← List.take_add]; exact r.2.2
        obtain ⟨u, hu, ha⟩ := key
        subst ha
        have e : (40 : Byte).toNat = 40 := rfl
        rw [e] at hu c6 c5
        have : rest.take 40 = k := by
          have := congrArg (List.take 40) hu
          rw [List.take_left' (by simp; omega), List.take_left' h] at this
          exact this
        rwa [this] at c6
      · cases hn
    · cases r

end Vault
