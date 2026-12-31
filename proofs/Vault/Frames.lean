/-
The part of EIP-8141 that the vault touches. THIS FILE HAS TO BE TRUSTED: read it next to the EIP
(github.com/ethereum/EIPs, commit 19ca3abf, EIPS/eip-8141.md). It was also compared with the source of the client that runs the
test network (github.com/lambdaclass/ethrex, commit 4ee3793, crates/vm/levm/src/opcode_handlers/frame_tx.rs) and tested
against it (test/).
-/
namespace Vault

abbrev Byte := BitVec 8
abbrev Bytes := List Byte
abbrev Word := BitVec 256
abbrev Addr := BitVec 160

/-- One frame of the transaction. Gas limits and value are left out: the vault never reads them. -/
structure Frame where
  mode : Fin 4            -- 0 DEFAULT, 1 VERIFY, 2 SENDER, 3 PROOF; the protocol allows no other
  flags : Nat             -- bits 0-1: the approval scope this frame allows
  target : Option Addr    -- none stands for the sender
  data : Bytes

/-- The frame transaction being executed, and the approval context at this moment. -/
structure FrameTx where
  sender : Addr
  frames : List Frame
  current : Fin 64        -- index of the frame that is running; a transaction has at most 64
  sigHash : Vector Byte 40 -- compute_sig_hash_40(tx): what every signer of this transaction signs. A free value here: that it
                          -- stands for this transaction and no other is assumed (SHAKE256, chain id, nonce)
  senderApproved : Bool
  payerSet : Bool
  covers : Bool           -- the resolved target's balance is at least max_cost
  nonceMax : Bool         -- the sender's nonce is 2^64 - 1

def Frame.resolved (f : Frame) (tx : FrameTx) : Addr := f.target.getD tx.sender

/-- EIP `claim_length`: the length of `k || m || key || msg` at the start of `d`, or none if it is malformed. -/
def claimLength : Bytes → Option Nat
  | k :: m :: rest =>
    if 32 ≤ k.toNat ∧ k.toNat ≤ 64 ∧ 32 ≤ m.toNat ∧ m.toNat ≤ 64 ∧ k.toNat + m.toNat ≤ rest.length
        ∧ (rest.take k.toNat).any (· != 0) = true
    then some (2 + k.toNat + m.toNat) else none
  | _ => none

/-- EIP `resolve_claim`: an all-zero message of 32 or 40 bytes stands for the signature hash of this transaction. -/
def resolveClaim (d sigHash : Bytes) : Option Bytes :=
  match claimLength d, d with
  | some n, k :: m :: _ =>
    let start := 2 + k.toNat
    if (m.toNat = 32 ∨ m.toNat = 40) ∧ (((d.take n).drop start).all (· == 0)) = true
    then some (d.take start ++ sigHash.take m.toNat) else some (d.take n)
  | _, _ => none

/-- A proof frame of this transaction proves the resolved claim `claim` under `verifier` (a full 32-byte word). A block
with a proof frame whose proof is wrong is invalid, so while code runs every claim listed here has been verified. -/
def proves (tx : FrameTx) (verifier : Word) (claim : Bytes) : Bool :=
  tx.frames.any fun f =>
    f.mode == 3 && (f.resolved tx).setWidth 256 == verifier && resolveClaim f.data tx.sigHash.toList == some claim

/-- `HASCLAIM(verifier, offset, length)` with `slice = memory[offset, offset + length)`. -/
def hasClaim (tx : FrameTx) (verifier : Word) (slice : Bytes) : Bool :=
  claimLength slice == some slice.length &&
    match resolveClaim slice tx.sigHash.toList with
    | some claim => proves tx verifier claim
    | none => false

inductive Approval | granted | reverts | halts
deriving DecidableEq

/-- `APPROVE` with this scope, executed by the account `self`. Scope bit 0 is payment, bit 1 is execution. The charge for
creating a sender that does not exist is left out: a sender that runs code exists. -/
def approval (tx : FrameTx) (f : Frame) (self : Addr) (static : Bool) (scope : Nat) : Approval :=
  let allowed := f.flags % 4
  let execution := scope.testBit 1
  let payment := scope.testBit 0
  if static ∧ f.mode ≠ 1 then .halts
  else if self ≠ f.resolved tx then .reverts
  else if scope = 0 ∨ scope ||| allowed ≠ allowed then .reverts
  else if execution ∧ (tx.senderApproved ∨ f.resolved tx ≠ tx.sender) then .reverts
  else if payment ∧ (tx.payerSet ∨ ¬ (tx.senderApproved ∨ execution) ∨ ¬ tx.covers) then .reverts
  else if payment ∧ tx.nonceMax then .halts
  else .granted

end Vault
