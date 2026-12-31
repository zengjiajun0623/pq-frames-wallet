import Vault.Paths
/-
The theorems. To know what is proved, read the definitions and statements here, then Frames.lean, Evm.lean and Code.lean.
`code` is the 231 deployed bytes; `execute code c sto gas` is one call `c` into it with the account's storage `sto` and
gas for `gas` instructions. Every theorem is for all callers, calldata, values, storages, transactions and gas unless
it says otherwise.
-/
namespace Vault

abbrev ENTRY_POINT : Addr := 0xaa#160
abbrev LEANSPHINCS_VERIFIER : Addr := 0x81a3#160

/-- This transaction carries a proof frame in which `k` signs this very transaction (its 40-byte signature hash), checked
by the leanSPHINCS verifier. -/
def Signed (tx : FrameTx) (k : Bytes) : Prop :=
  ∃ f ∈ tx.frames, f.mode = 3 ∧ f.resolved tx = LEANSPHINCS_VERIFIER ∧
    resolveClaim f.data tx.sigHash.toList = some (40 :: 40 :: (k ++ tx.sigHash.toList))

/-- The key in slot `i`: storage word 2i and the first 8 bytes of word 2i+1. -/
def key (sto : Storage) (i : Nat) : Bytes := keyOf (sto (w (2 * i))) (sto (w (2 * i + 1)))
/-- The unused 24 bytes of slot `i` are zero. -/
def Clean (sto : Storage) (i : Nat) : Prop := TailZero (sto (w (2 * i + 1)))

/-- Storage in which slot `i` holds `k`, zeros behind it, and nothing else is changed. -/
def putKey (sto : Storage) (i : Nat) (k : Bytes) : Storage :=
  sstore (sstore sto (w (2 * i)) (wordOf fun j => k.getD j 0)) (w (2 * i + 1)) (wordOf fun j => k.getD (32 + j) 0)

/-- What an owner relies on between transactions: three keys, none zero, all different. -/
structure Good (sto : Storage) : Prop where
  clean : ∀ i, i < 3 → Clean sto i
  nonzero : ∀ i, i < 3 → (key sto i).any (· != 0) = true
  different : ∀ i j, i < 3 → j < 3 → i ≠ j → key sto i ≠ key sto j

/-! ## Links between the statements above and the paths (helpers) -/

theorem hasClaim_iff (tx : FrameTx) {a b : Word} (h : TailZero b) :
    hasClaim tx LEAN (claimOf a b) = true ↔ Signed tx (keyOf a b) := by
  have hl := keyOf_length a b
  have hv : ∀ x : Addr, x.setWidth 256 = LEAN ↔ x = LEANSPHINCS_VERIFIER := fun x => by
    rw [show LEAN = LEANSPHINCS_VERIFIER.setWidth 256 by decide, addr_eq]
  rw [claimOf_clean h]
  cases nz : (keyOf a b).any (· != 0) with
  | false =>
    constructor
    · intro hh
      simp only [hasClaim, resolve_no_key hl nz] at hh
      simp at hh
    · rintro ⟨f, _, _, _, hr⟩
      rw [resolved_key_nonzero hl hr] at nz; cases nz
  | true =>
    obtain ⟨h1, h2⟩ := resolve_zero_msg hl nz tx.sigHash
    have len : (40 :: 40 :: (keyOf a b ++ List.replicate 40 (0 : Byte))).length = 82 := by
      simp only [List.length_cons, List.length_append, hl, List.length_replicate]
    simp only [hasClaim, h1, h2, len, proves, Signed, List.any_eq_true, Bool.and_eq_true, beq_iff_eq, true_and, hv]
    simp only [and_assoc]

theorem counts_iff (tx : FrameTx) {sto : Storage} {i : Nat} (h : Clean sto i) :
    counts tx sto i = true ↔ Signed tx (key sto i) := hasClaim_iff tx h

theorem two_of {a b d : Bool} : 2 ≤ a.toNat + b.toNat + d.toNat ↔ (a ∧ b) ∨ (a ∧ d) ∨ (b ∧ d) := by
  revert a b d; decide

theorem two_slots (p : Nat → Bool) :
    2 ≤ (p 0).toNat + (p 1).toNat + (p 2).toNat ↔ ∃ i j, i < j ∧ j < 3 ∧ p i = true ∧ p j = true := by
  rw [two_of]
  constructor
  · rintro (h | h | h)
    · exact ⟨0, 1, by omega, by omega, h⟩
    · exact ⟨0, 2, by omega, by omega, h⟩
    · exact ⟨1, 2, by omega, by omega, h⟩
  · rintro ⟨i, j, h1, h2, h⟩
    have : (i = 0 ∧ j = 1) ∨ (i = 0 ∧ j = 2) ∨ (i = 1 ∧ j = 2) := by omega
    rcases this with ⟨rfl, rfl⟩ | ⟨rfl, rfl⟩ | ⟨rfl, rfl⟩
    · exact Or.inl h
    · exact Or.inr (Or.inl h)
    · exact Or.inr (Or.inr h)

theorem top_byte (x : Word) : (x >>> 248).toNat = (byteAt x 0).toNat := by
  have := x.isLt
  simp only [byteAt, BitVec.toNat_ushiftRight, BitVec.extractLsb'_toNat, Nat.shiftRight_eq_div_pow]
  omega

theorem dataWord_byte (c : Call) (a : Nat) {i : Nat} (h : i < 32) : byteAt (dataWord c a) i = c.data.getD (a + i) 0 :=
  byteAt_wordOf _ h

/-- Data of the right shape, read back: slot byte and key. -/
theorem read_data {c : Call} {s : Byte} {k : Bytes} (hd : c.data = s :: k) (hk : k.length = 40) :
    (dataWord c 0 >>> 248).toNat = s.toNat ∧ dataWord c 1 = wordOf (fun j => k.getD j 0) ∧
    dataWord c 33 = wordOf (fun j => k.getD (32 + j) 0) ∧ TailZero (dataWord c 33) ∧
    keyOf (dataWord c 1) (dataWord c 33) = k := by
  have g : ∀ i, c.data.getD (1 + i) 0 = k.getD i 0 := fun i => by rw [hd, Nat.add_comm]; simp [List.getD]
  have e1 : dataWord c 1 = wordOf (fun j => k.getD j 0) := by unfold dataWord; simp only [g]
  have e2 : dataWord c 33 = wordOf (fun j => k.getD (32 + j) 0) := by
    unfold dataWord
    congr 1; funext i
    rw [show 33 + i = 1 + (32 + i) by omega, g]
  have tz : TailZero (dataWord c 33) := by
    intro i h1 h2
    rw [e2, byteAt_wordOf _ h2, List.getD, List.getElem?_eq_none (by omega)]; rfl
  refine ⟨?_, e1, e2, tz, ?_⟩
  · rw [top_byte, dataWord_byte _ _ (by omega), hd]; rfl
  · apply ext_get (keyOf_length _ _) hk
    intro i hi
    rw [keyOf_get _ _ hi, e1, e2]
    by_cases h : i < 32
    · rw [ite_eq_left h, byteAt_wordOf _ h]
      simp [List.getD, List.getElem?_eq_getElem (show i < k.length by omega)]
    · rw [ite_eq_right h, byteAt_wordOf _ (by omega), show 32 + (i - 32) = i by omega]
      simp [List.getD, List.getElem?_eq_getElem (show i < k.length by omega)]

theorem slotWord_eq {c : Call} {s : Nat} (h : (dataWord c 0 >>> 248).toNat = s) (hs : s < 3) :
    slotWord c = w (2 * s) ∧ 1 + slotWord c = w (2 * s + 1) := by
  have e : slotWord c = w (2 * s) := by
    apply BitVec.eq_of_toNat_eq
    rw [slotWord, BitVec.toNat_shiftLeft, h, BitVec.toNat_ofNat, Nat.shiftLeft_eq]
    omega
  refine ⟨e, ?_⟩
  rw [e]
  have : s = 0 ∨ s = 1 ∨ s = 2 := by omega
  rcases this with rfl | rfl | rfl <;> decide

theorem w_inj {a b : Nat} (ha : a < 6) (hb : b < 6) : w a = w b ↔ a = b := by
  constructor
  · intro h
    have := congrArg BitVec.toNat h
    simp only [BitVec.toNat_ofNat] at this
    omega
  · rintro rfl; rfl

theorem putKey_word (sto : Storage) (s : Nat) (k : Bytes) (x : Word) : putKey sto s k x =
    if x = w (2 * s + 1) then wordOf (fun j => k.getD (32 + j) 0) else if x = w (2 * s) then wordOf (fun j => k.getD j 0) else sto x := rfl

theorem putKey_same (sto : Storage) {s : Nat} (hs : s < 3) {k : Bytes} (hk : k.length = 40) :
    key (putKey sto s k) s = k ∧ Clean (putKey sto s k) s := by
  let c : Call := { address := 0, caller := 0, value := 0, data := 0 :: k, dataSize := by simp [hk], static := false, tx := none }
  obtain ⟨_, e1, e2, tz, ke⟩ := read_data (c := c) rfl hk
  have n : w (2 * s) ≠ w (2 * s + 1) := fun h => by have := (w_inj (by omega) (by omega)).1 h; omega
  unfold key Clean
  simp only [putKey_word, ite_true, ite_eq_right n]
  rw [← e1, ← e2]
  exact ⟨ke, tz⟩

theorem putKey_other (sto : Storage) {s i : Nat} (hs : s < 3) (hi : i < 3) (h : i ≠ s) (k : Bytes) :
    key (putKey sto s k) i = key sto i ∧ (Clean (putKey sto s k) i ↔ Clean sto i) := by
  have n : ∀ a b, a < 6 → b < 6 → a ≠ b → w a ≠ w b := fun a b ha hb hab h => hab ((w_inj ha hb).1 h)
  unfold key Clean
  simp only [putKey_word]
  rw [ite_eq_right (n _ _ (by omega) (by omega) (by omega)), ite_eq_right (n _ _ (by omega) (by omega) (by omega)),
    ite_eq_right (n _ _ (by omega) (by omega) (by omega)), ite_eq_right (n _ _ (by omega) (by omega) (by omega))]
  exact ⟨rfl, Iff.rfl⟩

theorem data_shape {c : Call} (h : c.data.length = 41) : ∃ s k, c.data = s :: k ∧ k.length = 40 := by
  match hd : c.data with
  | [] => rw [hd] at h; cases h
  | s :: k => rw [hd] at h; exact ⟨s, k, rfl, by simpa using h⟩

/-- What a call from the account itself does when it ends well. -/
theorem onReplace_stop {c : Call} {sto s' : Storage} (h : onReplace c sto = .stop s') :
    ∃ tx s k, c.tx = some tx ∧ s < 3 ∧ c.data = BitVec.ofNat 8 s :: k ∧ k.length = 40 ∧ c.static = false ∧
      Signed tx k ∧ (∀ i, i < 3 → Clean sto i → key sto i ≠ k) ∧ s' = putKey sto s k := by
  unfold onReplace at h
  split at h
  · cases h
  rename_i hl
  obtain ⟨s, k, hd, hk⟩ := data_shape (Decidable.not_not.1 hl)
  obtain ⟨r0, r1, r2, tz, rk⟩ := read_data hd hk
  split at h
  · cases h
  rename_i hs
  have hs3 : s.toNat < 3 := by omega
  split at h
  · cases h
  rename_i tx htx
  split at h
  · cases h
  rename_i hsig
  split at h
  · cases h
  rename_i hdup
  split at h
  · cases h
  rename_i hst
  injection h with h
  have hsig' := (hasClaim_iff tx tz).1 (by simpa using hsig)
  rw [rk] at hsig'
  refine ⟨tx, s.toNat, k, htx, hs3, by rw [hd]; simp, hk, by simpa using hst, hsig', ?_, ?_⟩
  · intro i hi hc he
    have := keyOf_inj hc tz (by rw [rk]; exact he)
    have same : sameAs c sto i := ⟨this.1.symm, this.2.symm⟩
    have : i = 0 ∨ i = 1 ∨ i = 2 := by omega
    apply hdup
    rcases this with rfl | rfl | rfl
    · exact Or.inl same
    · exact Or.inr (Or.inl same)
    · exact Or.inr (Or.inr same)
  · obtain ⟨w0, w1⟩ := slotWord_eq r0 hs3
    rw [← h, written, w1, w0, r1, r2]; rfl

theorem onVerify_cases (c : Call) (tx : FrameTx) (f : Frame) (sto : Storage) :
    onVerify c tx f sto = .approve 3 sto ∨ onVerify c tx f sto = .revert ∨ onVerify c tx f sto = .halt := by
  unfold onVerify
  split
  · cases approval tx f c.address c.static 3 <;> simp
  · simp

/-! # 1. Two of three -/

/-- **The account approves only if two different slots hold keys that signed this transaction**, and only in
a VERIFY frame, called by the protocol, for execution and payment together. (`Clean` holds after the birth batch and
for ever: theorem 3.) -/
theorem approve_needs_two {c : Call} {sto sto' : Storage} {gas scope : Nat} (clean : ∀ i, i < 3 → Clean sto i)
    (h : execute code c sto gas = .approve scope sto') :
    scope = 3 ∧ sto' = sto ∧ c.caller = ENTRY_POINT ∧
    ∃ tx f, c.tx = some tx ∧ tx.frames[tx.current.val]? = some f ∧ f.mode = 1 ∧
      ∃ i j, i < j ∧ j < 3 ∧ Signed tx (key sto i) ∧ Signed tx (key sto j) := by
  rcases runs c sto gas with e | e
  · rw [e] at h; cases h
  rw [e] at h
  unfold outcome at h
  split at h
  · rename_i hc
    unfold onFrame at h
    split at h
    · cases h
    rename_i tx htx
    split at h
    · cases h
    rename_i f hf
    split at h
    · rename_i hm
      unfold onVerify at h
      split at h
      · rename_i h2
        obtain ⟨i, j, h1, h3, ci, cj⟩ := (two_slots (counts tx sto)).1 h2
        split at h
        · injection h with a b
          exact ⟨a.symm, b.symm, hc, tx, f, htx, hf, hm, i, j, h1, h3,
            (counts_iff tx (clean i (by omega))).1 ci, (counts_iff tx (clean j h3)).1 cj⟩
        · cases h
        · cases h
      · cases h
    · cases h
  split at h
  · unfold onReplace at h
    repeat' split at h
    all_goals cases h
  · cases h

/-- **The same for an account after birth, in full**: two different keys, each in a slot, signed this transaction; the frame is a
VERIFY frame for this account, the account is the sender, and the frame allows execution and payment. (Stated and proved by the
independent reviewer.) -/
theorem approve_two_keys {c : Call} {sto sto' : Storage} {gas scope : Nat} (g : Good sto)
    (h : execute code c sto gas = .approve scope sto') :
    ∃ tx f a b, c.tx = some tx ∧ tx.frames[tx.current.val]? = some f ∧ f.mode = 1 ∧ f.resolved tx = c.address ∧ tx.sender = c.address ∧
      f.flags % 4 = 3 ∧ a ≠ b ∧ Signed tx a ∧ Signed tx b ∧ (∃ i, i < 3 ∧ key sto i = a) ∧ (∃ j, j < 3 ∧ key sto j = b) := by
  obtain ⟨hs, _, hc, tx, f, h1, h2, h3, i, j, h4, h5, h6, h7⟩ := approve_needs_two g.clean h
  have ha : approval tx f c.address c.static 3 = .granted := by
    rcases runs c sto gas with e | e
    · rw [e] at h; cases h
    · rw [e] at h
      simp only [outcome, onFrame, ite_eq_left hc, h1, h2, ite_eq_left h3, onVerify] at h
      split at h
      · split at h
        · assumption
        · cases h
        · cases h
      · cases h
  have hf : c.address = f.resolved tx ∧ f.resolved tx = tx.sender ∧ f.flags % 4 = 3 := by
    have hlt : f.flags % 4 < 4 := Nat.mod_lt _ (by decide)
    unfold approval at ha
    simp only [] at ha
    split at ha
    · cases ha
    split at ha
    · cases ha
    rename_i a1
    split at ha
    · cases ha
    rename_i a2
    split at ha
    · cases ha
    rename_i a3
    refine ⟨Decidable.not_not.1 a1, ?_, ?_⟩
    · apply Decidable.not_not.1; intro hne; exact a3 ⟨by decide, Or.inr hne⟩
    · have hor : 3 ||| f.flags % 4 = f.flags % 4 := Decidable.not_not.1 fun hne => a2 (Or.inr hne)
      generalize f.flags % 4 = q at hor hlt
      have : q = 0 ∨ q = 1 ∨ q = 2 ∨ q = 3 := by omega
      rcases this with rfl | rfl | rfl | rfl <;> revert hor <;> decide
  exact ⟨tx, f, _, _, h1, h2, h3, hf.1.symm, by rw [hf.1, hf.2.1], hf.2.2, g.different i j (by omega) h5 (by omega), h6, h7, ⟨i, by omega, rfl⟩, ⟨j, h5, rfl⟩⟩

/-- What the protocol asks of this frame before APPROVE(3) takes effect; nothing here depends on the vault's code. -/
structure ProtocolAllows (c : Call) (tx : FrameTx) (f : Frame) : Prop where
  target : f.resolved tx = c.address      -- the frame is for this account,
  sender : tx.sender = c.address          -- which is the sender,
  scope : f.flags % 4 = 3                 -- and may approve execution and payment
  first : tx.senderApproved = false ∧ tx.payerSet = false
  balance : tx.covers = true
  nonce : tx.nonceMax = false

/-- **With two signing keys and enough gas the account approves.** -/
theorem two_keys_approve {c : Call} {sto : Storage} {gas : Nat} {tx : FrameTx} {f : Frame} {i j : Nat}
    (clean : ∀ i, i < 3 → Clean sto i) (enoughGas : enough ≤ gas)
    (caller : c.caller = ENTRY_POINT) (htx : c.tx = some tx) (hf : tx.frames[tx.current.val]? = some f) (hm : f.mode = 1)
    (ok : ProtocolAllows c tx f) (hij : i < j) (hj : j < 3) (si : Signed tx (key sto i)) (sj : Signed tx (key sto j)) :
    execute code c sto gas = .approve 3 sto := by
  rw [runs_enough c sto enoughGas]
  have h2 := (two_slots (counts tx sto)).2 ⟨i, j, hij, hj, (counts_iff tx (clean i (by omega))).2 si, (counts_iff tx (clean j hj)).2 sj⟩
  have ha : approval tx f c.address c.static 3 = .granted := by
    simp [approval, hm, ok.target, ok.sender, ok.scope, ok.first.1, ok.first.2, ok.balance, ok.nonce, Nat.testBit]
  simp only [outcome, onFrame, onVerify, ite_eq_left caller, htx, hf, ite_eq_left hm, ite_eq_left h2, ha]

/-- With fewer than two the frame fails, which makes the transaction invalid. -/
theorem fewer_than_two_fail {c : Call} {sto : Storage} {gas : Nat} {tx : FrameTx} {f : Frame}
    (clean : ∀ i, i < 3 → Clean sto i) (caller : c.caller = ENTRY_POINT) (htx : c.tx = some tx)
    (hf : tx.frames[tx.current.val]? = some f) (hm : f.mode = 1)
    (few : ¬ ∃ i j, i < j ∧ j < 3 ∧ Signed tx (key sto i) ∧ Signed tx (key sto j)) :
    execute code c sto gas = .outOfGas ∨ execute code c sto gas = .revert := by
  have h2 : ¬ 2 ≤ (counts tx sto 0).toNat + (counts tx sto 1).toNat + (counts tx sto 2).toNat := fun h => by
    obtain ⟨i, j, h1, h3, ci, cj⟩ := (two_slots (counts tx sto)).1 h
    exact few ⟨i, j, h1, h3, (counts_iff tx (clean i (by omega))).1 ci, (counts_iff tx (clean j h3)).1 cj⟩
  rcases runs c sto gas with e | e
  · exact Or.inl e
  · right
    rw [e]
    simp only [outcome, onFrame, onVerify, ite_eq_left caller, htx, hf, ite_eq_left hm, ite_eq_right h2]

/-! # 2. Writing a key -/

/-- **If a call changes storage at all**, it came from the account itself, outside a STATICCALL, with data
`slot (0, 1 or 2) || key (40 bytes)`; the new key signed this transaction and is in no slot (none without rubbish behind its
key, which after birth is all of them); and the change is exactly that key in that slot. -/
theorem change_means {c : Call} {sto : Storage} {gas : Nat} (h : (execute code c sto gas).storage sto ≠ sto) :
    c.caller = c.address ∧ c.caller ≠ ENTRY_POINT ∧
    ∃ tx s k, c.tx = some tx ∧ s < 3 ∧ c.data = BitVec.ofNat 8 s :: k ∧ k.length = 40 ∧ c.static = false ∧
      Signed tx k ∧ (∀ i, i < 3 → Clean sto i → key sto i ≠ k) ∧
      execute code c sto gas = .stop (putKey sto s k) := by
  rcases runs c sto gas with e | e
  · rw [e] at h; exact absurd rfl h
  rw [e] at h ⊢
  unfold outcome at h ⊢
  split at h
  · exfalso
    unfold onFrame at h
    split at h
    · exact h rfl
    split at h
    · exact h rfl
    split at h
    · rename_i tx _ _ f _ _
      rcases onVerify_cases c tx f sto with e | e | e <;> (rw [e] at h; exact h rfl)
    · exact h rfl
  rename_i n1
  split at h
  · rename_i hself
    rw [ite_eq_right n1, ite_eq_left hself]
    match hr : onReplace c sto with
    | .stop s' =>
      obtain ⟨tx, s, k, h1, h2, h3, h4, h5, h6, h7, h8⟩ := onReplace_stop hr
      exact ⟨hself, n1, tx, s, k, h1, h2, h3, h4, h5, h6, h7, by rw [h8]⟩
    | .approve a s' =>
      exfalso
      unfold onReplace at hr
      repeat' split at hr
      all_goals cases hr
    | .revert | .halt | .outOfGas | .unsupported _ => rw [hr] at h; exact absurd rfl h
  · exact absurd rfl h

/-- What `putKey` does, word by word and key by key. -/
theorem putKey_means (sto : Storage) {s : Nat} (hs : s < 3) {k : Bytes} (hk : k.length = 40) :
    key (putKey sto s k) s = k ∧ Clean (putKey sto s k) s ∧
    (∀ x, x ≠ w (2 * s) → x ≠ w (2 * s + 1) → putKey sto s k x = sto x) ∧
    (∀ i, i < 3 → i ≠ s → key (putKey sto s k) i = key sto i) :=
  ⟨(putKey_same sto hs hk).1, (putKey_same sto hs hk).2,
    fun x h1 h2 => by rw [putKey_word, ite_eq_right h2, ite_eq_right h1],
    fun i hi hne => (putKey_other sto hs hi hne k).1⟩

/-- **The other way**: such a call, with enough gas, writes the key. -/
theorem replace_works {c : Call} {sto : Storage} {gas : Nat} {tx : FrameTx} {s : Nat} {k : Bytes} (enoughGas : enough ≤ gas)
    (self : c.caller = c.address) (notEntry : c.caller ≠ ENTRY_POINT) (htx : c.tx = some tx) (hs : s < 3)
    (hd : c.data = BitVec.ofNat 8 s :: k) (hk : k.length = 40) (hst : c.static = false) (signed : Signed tx k)
    (new : ∀ i, i < 3 → key sto i ≠ k) : execute code c sto gas = .stop (putKey sto s k) := by
  obtain ⟨r0, r1, r2, tz, rk⟩ := read_data hd hk
  have sn : (BitVec.ofNat 8 s).toNat = s := by rw [BitVec.toNat_ofNat]; omega
  rw [sn] at r0
  obtain ⟨w0, w1⟩ := slotWord_eq r0 hs
  have hl : ¬ c.data.length ≠ 41 := by rw [hd]; simp [hk]
  have h2 : ¬ 2 < (dataWord c 0 >>> 248).toNat := by omega
  have hsig : ¬ hasClaim tx LEAN (claimOf (dataWord c 1) (dataWord c 33)) = false := by
    rw [(hasClaim_iff tx tz).2 (by rw [rk]; exact signed)]; simp
  have ne : ∀ i, i < 3 → ¬ sameAs c sto i := fun i hi h => new i hi (by unfold key; rw [← h.1, ← h.2, rk])
  have hdup : ¬ (sameAs c sto 0 ∨ sameAs c sto 1 ∨ sameAs c sto 2) := by
    rintro (h | h | h)
    · exact ne 0 (by omega) h
    · exact ne 1 (by omega) h
    · exact ne 2 (by omega) h
  have wr : written c sto = putKey sto s k := by rw [written, w1, w0, r1, r2]; rfl
  rw [runs_enough c sto enoughGas]
  simp only [outcome, onReplace, ite_eq_right notEntry, ite_eq_left self, ite_eq_right hl, ite_eq_right h2, htx,
    ite_eq_right hsig, ite_eq_right hdup, hst, wr]
  rfl

/-! # 3. The three keys stay different -/

theorem good_put {sto : Storage} (g : Good sto) {s : Nat} (hs : s < 3) {k : Bytes} (hk : k.length = 40)
    (nz : k.any (· != 0) = true) (new : ∀ i, i < 3 → key sto i ≠ k) : Good (putKey sto s k) := by
  obtain ⟨p1, p2⟩ := putKey_same sto hs hk
  have o := fun i hi hne => putKey_other sto hs (i := i) hi hne k
  refine ⟨?_, ?_, ?_⟩
  · intro i hi
    by_cases h : i = s
    · subst h; exact p2
    · exact (o i hi h).2.2 (g.clean i hi)
  · intro i hi
    by_cases h : i = s
    · subst h; rw [p1]; exact nz
    · rw [(o i hi h).1]; exact g.nonzero i hi
  · intro i j hi hj hij
    by_cases h : i = s
    · subst h; rw [p1, (o j hj (Ne.symm hij)).1]; exact Ne.symm (new j hj)
    · by_cases h' : j = s
      · subst h'; rw [p1, (o i hi h).1]; exact new i hi
      · rw [(o i hi h).1, (o j hj h').1]; exact g.different i j hi hj hij

theorem signed_nonzero {tx : FrameTx} {k : Bytes} (hk : k.length = 40) (h : Signed tx k) : k.any (· != 0) = true := by
  obtain ⟨f, _, _, _, hr⟩ := h
  exact resolved_key_nonzero hk hr

/-- One call, whatever it is, keeps the three keys good. -/
theorem good_call {sto : Storage} (g : Good sto) (c : Call) (gas : Nat) : Good ((execute code c sto gas).storage sto) := by
  by_cases h : (execute code c sto gas).storage sto = sto
  · rw [h]; exact g
  · obtain ⟨_, _, tx, s, k, _, hs, _, hk, _, sg, new, e⟩ := change_means h
    rw [e]
    exact good_put g hs hk (signed_nonzero hk sg) (fun i hi => new i hi (g.clean i hi))

/-- The storages the account can have after any number of calls into its code, from anybody, in any transactions. When
a transaction, a frame or a batch is undone, storage goes back to an earlier one of these. -/
inductive Later (sto : Storage) : Storage → Prop
  | now : Later sto sto
  | call {s : Storage} (before : Later sto s) (c : Call) (gas : Nat) : Later sto ((execute code c s gas).storage s)

/-- **Once the three keys are good they stay good for ever.** -/
theorem good_for_ever {sto sto' : Storage} (g : Good sto) (l : Later sto sto') : Good sto' := by
  induction l with
  | now => exact g
  | call _ c gas ih => exact good_call ih c gas

/-- A key write of the birth batch: a call of the account to itself with `slot || key`, which succeeds. -/
structure Writes (c : Call) (gas s : Nat) (k : Bytes) (before after : Storage) : Prop where
  self : c.caller = c.address
  notEntry : c.caller ≠ ENTRY_POINT
  data : c.data = BitVec.ofNat 8 s :: k
  success : execute code c before gas = .stop after

theorem writes_means {c : Call} {gas s : Nat} {k : Bytes} {sto sto' : Storage} (hs : s < 3) (hw : Writes c gas s k sto sto') :
    k.length = 40 ∧ (∃ tx, c.tx = some tx ∧ Signed tx k) ∧ (∀ i, i < 3 → Clean sto i → key sto i ≠ k) ∧ sto' = putKey sto s k := by
  have h := hw.success
  rcases runs c sto gas with e | e
  · rw [e] at h; cases h
  rw [e] at h
  unfold outcome at h
  rw [ite_eq_right hw.notEntry, ite_eq_left hw.self] at h
  obtain ⟨tx, s', k', h1, h2, h3, h4, _, h6, h7, h8⟩ := onReplace_stop h
  rw [hw.data] at h3
  injection h3 with a b
  subst b
  have : s = s' := by have := congrArg BitVec.toNat a; simp only [BitVec.toNat_ofNat] at this; omega
  subst this
  exact ⟨h4, ⟨tx, h1, h6⟩, h7, h8⟩

/-- **Birth.** Whatever an earlier code left in storage: if the three writes of the birth batch succeed, one after the
other, slots 0, 1, 2 hold exactly these three keys, each has signed, and they are good (so they stay good). -/
theorem birth {left s1 s2 s3 : Storage} {c0 c1 c2 : Call} {g0 g1 g2 : Nat} {k0 k1 k2 : Bytes}
    (h0 : Writes c0 g0 0 k0 left s1) (h1 : Writes c1 g1 1 k1 s1 s2) (h2 : Writes c2 g2 2 k2 s2 s3) :
    key s3 0 = k0 ∧ key s3 1 = k1 ∧ key s3 2 = k2 ∧ Good s3 ∧
    (∃ tx, c0.tx = some tx ∧ Signed tx k0) ∧ (∃ tx, c1.tx = some tx ∧ Signed tx k1) ∧ (∃ tx, c2.tx = some tx ∧ Signed tx k2) := by
  obtain ⟨l0, sg0, _, rfl⟩ := writes_means (by omega) h0
  obtain ⟨l1, sg1, n1, rfl⟩ := writes_means (by omega) h1
  obtain ⟨l2, sg2, n2, rfl⟩ := writes_means (by omega) h2
  obtain ⟨a0, b0⟩ := putKey_same left (s := 0) (by omega) l0
  have n10 := n1 0 (by omega) b0
  rw [a0] at n10
  generalize putKey left 0 k0 = x at *
  obtain ⟨a1, b1⟩ := putKey_same x (s := 1) (by omega) l1
  obtain ⟨o1, p1⟩ := putKey_other x (s := 1) (i := 0) (by omega) (by omega) (by omega) k1
  have n20 := n2 0 (by omega) (p1.2 b0)
  have n21 := n2 1 (by omega) b1
  rw [o1, a0] at n20
  rw [a1] at n21
  rw [a0] at o1
  replace p1 := p1.2 b0
  generalize putKey x 1 k1 = y at *
  obtain ⟨a2, b2⟩ := putKey_same y (s := 2) (by omega) l2
  obtain ⟨o20, p20⟩ := putKey_other y (s := 2) (i := 0) (by omega) (by omega) (by omega) k2
  obtain ⟨o21, p21⟩ := putKey_other y (s := 2) (i := 1) (by omega) (by omega) (by omega) k2
  rw [o1] at o20
  rw [a1] at o21
  refine ⟨o20, o21, a2, ⟨?_, ?_, ?_⟩, sg0, sg1, sg2⟩
  · intro i hi
    match i with
    | 0 => exact p20.2 p1
    | 1 => exact p21.2 b1
    | 2 => exact b2
  · intro i hi
    match i with
    | 0 => obtain ⟨_, _, s⟩ := sg0; rw [o20]; exact signed_nonzero l0 s
    | 1 => obtain ⟨_, _, s⟩ := sg1; rw [o21]; exact signed_nonzero l1 s
    | 2 => obtain ⟨_, _, s⟩ := sg2; rw [a2]; exact signed_nonzero l2 s
  · intro i j hi hj hij
    match i, j with
    | 0, 0 | 1, 1 | 2, 2 => exact absurd rfl hij
    | 0, 1 => rw [o20, o21]; exact n10
    | 1, 0 => rw [o20, o21]; exact Ne.symm n10
    | 0, 2 => rw [o20, a2]; exact n20
    | 2, 0 => rw [o20, a2]; exact Ne.symm n20
    | 1, 2 => rw [o21, a2]; exact n21
    | 2, 1 => rw [o21, a2]; exact Ne.symm n21

/-! # 4. No other door -/

/-- **Every run ends**: 166 instructions are always enough, whatever the input. -/
theorem always_ends (c : Call) (sto : Storage) {gas : Nat} (h : enough ≤ gas) : execute code c sto gas ≠ .outOfGas := by
  rw [runs_enough c sto h]
  unfold outcome onFrame onReplace onVerify
  repeat' split
  all_goals simp

/-- **No run reaches an opcode outside the model.** The model has no CALL, CALLCODE, DELEGATECALL, STATICCALL, CREATE,
CREATE2, SELFDESTRUCT, SETSELFDELEGATE, LOG or anything else that acts on the world but SSTORE and APPROVE. -/
theorem no_other_door (c : Call) (sto : Storage) (gas : Nat) (op : Byte) : execute code c sto gas ≠ .unsupported op := by
  rcases runs c sto gas with e | e
  · rw [e]; simp
  · rw [e]
    unfold outcome onFrame onReplace onVerify
    repeat' split
    all_goals simp

/-- The instructions of a code, in order; the data of a PUSH is skipped. -/
def instructions : Bytes → (skip : Nat) → List Byte
  | [], _ => []
  | _ :: bs, skip + 1 => instructions bs skip
  | b :: bs, 0 => b :: match decode b with
    | .push n => instructions bs n
    | _ => instructions bs 0

/-- The same, seen in the bytes: read from the start, the code is made of these opcodes and no others. -/
theorem only_these_opcodes : ∀ b ∈ instructions code 0, b.toNat ∈
    [0x00, 0x01, 0x10, 0x11, 0x14, 0x15, 0x17, 0x18, 0x1b, 0x1c, 0x30, 0x33, 0x35, 0x36, 0x51, 0x52, 0x54, 0x55, 0x57,
     0x5b, 0x5f, 0x60, 0x61, 0x81, 0x90, 0xaa, 0xb0, 0xb3, 0xb4, 0xfd] := by decide

/-- Anybody else's call, with any data and value: it stops at once and changes nothing. -/
theorem others_do_nothing {c : Call} (sto : Storage) {gas : Nat} (h : enough ≤ gas) (h1 : c.caller ≠ ENTRY_POINT)
    (h2 : c.caller ≠ c.address) : execute code c sto gas = .stop sto := by
  rw [runs_enough c sto h, outcome, ite_eq_right h1, ite_eq_right h2]

/-- A frame of the protocol that is not a VERIFY frame: the same. -/
theorem other_frames_do_nothing {c : Call} (sto : Storage) {gas : Nat} {tx : FrameTx} {f : Frame} (h : enough ≤ gas)
    (h1 : c.caller = ENTRY_POINT) (htx : c.tx = some tx) (hf : tx.frames[tx.current.val]? = some f) (hm : f.mode ≠ 1) :
    execute code c sto gas = .stop sto := by
  rw [runs_enough c sto h]
  simp only [outcome, onFrame, ite_eq_left h1, htx, hf, ite_eq_right hm]

/-- A call from the account itself with data that is too short, too long, or names a slot above 2 reverts. An empty
one too: a payment of the account to itself fails. -/
theorem odd_data_reverts {c : Call} (sto : Storage) {gas : Nat} (h : enough ≤ gas) (h1 : c.caller = c.address)
    (h2 : c.caller ≠ ENTRY_POINT) (odd : c.data.length ≠ 41 ∨ 2 < (c.data.getD 0 0).toNat) :
    execute code c sto gas = .revert := by
  rw [runs_enough c sto h, outcome, ite_eq_right h2, ite_eq_left h1, onReplace]
  by_cases hl : c.data.length ≠ 41
  · rw [ite_eq_left hl]
  · rw [ite_eq_right hl, ite_eq_left]
    rw [top_byte, dataWord_byte _ _ (by omega)]
    exact odd.resolve_left hl

end Vault
