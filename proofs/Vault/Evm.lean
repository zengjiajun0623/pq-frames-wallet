import Vault.Frames
/-
A small EVM: the opcodes the vault uses (and three more, so that broken versions of it can be run). THIS FILE HAS TO BE
TRUSTED as well. Every other opcode ends the run as `unsupported`; `Vault.no_other_door` proves the vault never gets there.

Gas. No opcode here can read the gas that is left, so all gas can do is end the run at some instruction, with everything
undone. `run` therefore takes the number of instructions the gas pays for, and the theorems hold for every number: that
covers both kinds of gas, every price list and every gas limit.
-/
namespace Vault

/-! ## Words and bytes (big endian) -/

/-- Byte `i` of a word; byte 0 is the most significant. -/
def byteAt (w : Word) (i : Nat) : Byte := w.extractLsb' (8 * (31 - i)) 8
/-- `f 0 || f 1 || ... || f (n-1)`. -/
def cat (f : Nat → Byte) : (n : Nat) → BitVec (8 * n)
  | 0 => 0
  | n + 1 => cat f n ++ f n
def wordOf (f : Nat → Byte) : Word := cat f 32

/-! ## Memory, storage, calls -/

abbrev Memory := Nat → Byte
abbrev Storage := Word → Word

def mstore (m : Memory) (a : Nat) (w : Word) : Memory :=
  fun i => if a ≤ i ∧ i < a + 32 then byteAt w (i - a) else m i
def mload (m : Memory) (a : Nat) : Word := wordOf fun i => m (a + i)
def slice (m : Memory) (a n : Nat) : Bytes := (List.range n).map fun i => m (a + i)
def sstore (s : Storage) (k v : Word) : Storage := fun x => if x = k then v else s x

/-- One call that runs the code: who calls whom, with what. `static` is set inside a STATICCALL and in VERIFY frames;
`tx` is none in a transaction that is not a frame transaction. -/
structure Call where
  address : Addr
  caller : Addr
  value : Word
  data : Bytes
  dataSize : data.length < 2 ^ 256   -- true of all calldata: its length is a word
  static : Bool
  tx : Option FrameTx

structure State where
  pc : Nat
  stack : List Word
  mem : Memory
  sto : Storage

inductive Outcome
  | stop (sto : Storage)
  | approve (scope : Nat) (sto : Storage)
  | revert
  | halt                      -- exceptional halt
  | outOfGas
  | unsupported (op : Byte)   -- an opcode that this model does not have

/-- Storage after the call: all writes are undone unless it ended with STOP or APPROVE. -/
def Outcome.storage (before : Storage) : Outcome → Storage
  | .stop s | .approve _ s => s
  | _ => before

/-! ## Opcodes -/

inductive Op
  | stop | add | lt | gt | eq | iszero | and | or | xor | shl | shr | address | caller | calldataload | calldatasize
  | pop | mload | mstore | sload | sstore | jump | jumpi | jumpdest | push (n : Nat) | dup (n : Nat) | swap (n : Nat)
  | revert | approve | txparam | frameparam | hasclaim | other
deriving DecidableEq

def decode (b : Byte) : Op :=
  let n := b.toNat
  if 0x5f ≤ n ∧ n ≤ 0x7f then .push (n - 0x5f)
  else if 0x80 ≤ n ∧ n ≤ 0x8f then .dup (n - 0x80)
  else if 0x90 ≤ n ∧ n ≤ 0x9f then .swap (n - 0x90)
  else match n with
    | 0x00 => .stop | 0x01 => .add | 0x10 => .lt | 0x11 => .gt | 0x14 => .eq | 0x15 => .iszero | 0x16 => .and
    | 0x17 => .or | 0x18 => .xor | 0x1b => .shl | 0x1c => .shr | 0x30 => .address | 0x33 => .caller
    | 0x35 => .calldataload | 0x36 => .calldatasize | 0x50 => .pop | 0x51 => .mload | 0x52 => .mstore
    | 0x54 => .sload | 0x55 => .sstore | 0x56 => .jump | 0x57 => .jumpi | 0x5b => .jumpdest | 0xfd => .revert
    | 0xaa => .approve | 0xb0 => .txparam | 0xb3 => .frameparam | 0xb4 => .hasclaim
    | _ => .other

/-- Positions of the JUMPDEST bytes that are instructions and not data of a PUSH. `skip` bytes of push data are ahead. -/
def jumpdests : Bytes → (skip pos : Nat) → List Nat
  | [], _, _ => []
  | _ :: bs, skip + 1, pos => jumpdests bs skip (pos + 1)
  | b :: bs, 0, pos =>
    match decode b with
    | .push n => jumpdests bs n (pos + 1)
    | .jumpdest => pos :: jumpdests bs 0 (pos + 1)
    | _ => jumpdests bs 0 (pos + 1)

/-- The `n` bytes after position `pc` as a number; zeros follow the end of the code. -/
def pushed (code : Bytes) (pc : Nat) : Nat → Nat
  | 0 => 0
  | n + 1 => pushed code pc n * 256 + (code.getD (pc + 1 + n) 0).toNat

def flag (b : Bool) : Word := if b then 1 else 0

inductive Next
  | go (s : State)
  | done (o : Outcome)

/-- Go on behind an instruction of `len` bytes, with this stack (at most 1024 words). -/
def State.next (s : State) (stack : List Word) (len : Nat := 1) : Next :=
  if stack.length ≤ 1024 then .go { s with pc := s.pc + len, stack } else .done .halt

def jumpTo (code : Bytes) (s : State) (dest : Word) (stack : List Word) : Next :=
  if (jumpdests code 0 0).contains dest.toNat then .go { s with pc := dest.toNat, stack } else .done .halt

/-- One instruction. A stack that is too short falls through to the last line. -/
def step (code : Bytes) (c : Call) (s : State) : Next :=
  let byte := code.getD s.pc 0
  match decode byte, s.stack with
  | .stop, _ => .done (.stop s.sto)
  | .add, a :: b :: r => s.next ((a + b) :: r)
  | .lt, a :: b :: r => s.next (flag (a.toNat < b.toNat) :: r)
  | .gt, a :: b :: r => s.next (flag (a.toNat > b.toNat) :: r)
  | .eq, a :: b :: r => s.next (flag (a = b) :: r)
  | .iszero, a :: r => s.next (flag (a = 0) :: r)
  | .and, a :: b :: r => s.next ((a &&& b) :: r)
  | .or, a :: b :: r => s.next ((a ||| b) :: r)
  | .xor, a :: b :: r => s.next ((a ^^^ b) :: r)
  | .shl, a :: b :: r => s.next ((if a.toNat < 256 then b <<< a.toNat else 0) :: r)
  | .shr, a :: b :: r => s.next ((if a.toNat < 256 then b >>> a.toNat else 0) :: r)
  | .address, r => s.next (c.address.setWidth 256 :: r)
  | .caller, r => s.next (c.caller.setWidth 256 :: r)
  | .calldataload, a :: r => s.next (wordOf (fun i => c.data.getD (a.toNat + i) 0) :: r)
  | .calldatasize, r => s.next (BitVec.ofNat 256 c.data.length :: r)
  | .pop, _ :: r => s.next r
  | .mload, a :: r => s.next (mload s.mem a.toNat :: r)
  | .mstore, a :: v :: r => { s with mem := mstore s.mem a.toNat v }.next r
  | .sload, k :: r => s.next (s.sto k :: r)
  | .sstore, k :: v :: r => if c.static then .done .halt else { s with sto := sstore s.sto k v }.next r
  | .jump, d :: r => jumpTo code s d r
  | .jumpi, d :: x :: r => if x = 0 then s.next r else jumpTo code s d r
  | .jumpdest, r => s.next r
  | .push n, r => s.next (BitVec.ofNat 256 (pushed code s.pc n) :: r) (n + 1)
  | .dup n, r => match r[n]? with
    | some x => s.next (x :: r)
    | none => .done .halt
  | .swap n, a :: r => match r[n]? with
    | some x => s.next (x :: r.set n a)
    | none => .done .halt
  | .revert, _ :: _ :: _ => .done .revert
  | .approve, _ :: _ :: scope :: _ => match c.tx with
    | none => .done .halt
    | some tx => match tx.frames[tx.current.val]? with
      | none => .done .halt
      | some f => match approval tx f c.address c.static scope.toNat with
        | .granted => .done (.approve scope.toNat s.sto)
        | .reverts => .done .revert
        | .halts => .done .halt
  | .txparam, p :: r => match c.tx with
    | none => .done .halt
    | some tx =>
      if p.toNat = 0x0a then s.next (BitVec.ofNat 256 tx.current :: r)   -- TXPARAM_CURRENT_FRAME_INDEX
      else .done (.unsupported byte)
  | .frameparam, i :: p :: r => match c.tx with
    | none => .done .halt
    | some tx =>
      if p.toNat = 2 then match tx.frames[i.toNat]? with                 -- FRAMEPARAM_MODE
        | some f => s.next (BitVec.ofNat 256 f.mode :: r)
        | none => .done .halt
      else .done (.unsupported byte)
  | .hasclaim, v :: a :: n :: r => match c.tx with
    | none => .done .halt
    | some tx =>                                                         -- another length reads no memory
      s.next (flag (if 66 ≤ n.toNat ∧ n.toNat ≤ 130 then hasClaim tx v (slice s.mem a.toNat n.toNat) else false) :: r)
  | .other, _ => .done (.unsupported byte)
  | _, _ => .done .halt

def run (code : Bytes) (c : Call) : (gas : Nat) → State → Outcome
  | 0, _ => .outOfGas
  | gas + 1, s => match step code c s with
    | .go s' => run code c gas s'
    | .done o => o

/-- A call into `code` with the account's storage `sto` and gas for `gas` instructions. -/
def execute (code : Bytes) (c : Call) (sto : Storage) (gas : Nat) : Outcome :=
  run code c gas { pc := 0, stack := [], mem := fun _ => 0, sto }

end Vault
