import Vault.Code
/-
Test only: reads what test/compare.ts wrote and prints what the model says for the same inputs. The frame loop below is
written for these tests; the theorems do not use it.
-/
open Vault

def hexVal (c : Char) : Nat := if c.isDigit then c.toNat - 48 else c.toNat - 87
def num (s : String) : Nat := s.foldl (fun a c => a * 16 + hexVal c) 0
def pairs : List Char → Bytes
  | a :: b :: r => BitVec.ofNat 8 (hexVal a * 16 + hexVal b) :: pairs r
  | _ => []
def bytes (s : String) : Bytes := if s = "-" then [] else pairs s.toList
def hex (n : Nat) : String := String.ofList (Nat.toDigits 16 n)

structure Account where
  addr : Addr
  code : Bytes
  sto : List (Nat × Nat)

def look (l : List (Nat × Nat)) : Storage := fun k => BitVec.ofNat 256 ((l.lookup k.toNat).getD 0)
/-- The slots that a run of these programs can write: they push slot numbers below 256, or odd ones we list by running. -/
partial def writes (code : Bytes) (c : Call) (gas : Nat) (s : State) (acc : List Nat) : List Nat :=
  if gas = 0 then acc else
  let acc := match decode (code.getD s.pc 0), s.stack with
    | .sstore, k :: _ => k.toNat :: acc
    | _, _ => acc
  match step code c s with
  | .go s' => writes code c (gas - 1) s' acc
  | .done _ => acc

def showSto (l : List (Nat × Nat)) : String :=
  let l := (l.filter (·.2 ≠ 0)).mergeSort (fun a b => a.1 ≤ b.1)
  if l.isEmpty then "-" else ",".intercalate (l.map fun (k, v) => s!"{hex k}={hex v}")

def GAS := 20000

/-- One call: did it succeed, what did it approve, the new storage. -/
def call (a : Account) (caller : Addr) (data : Bytes) (static : Bool) (tx : Option FrameTx) : String × Option Nat × Account :=
  if h : data.length < 2 ^ 256 then
    let c : Call := { address := a.addr, caller, value := 0, data, dataSize := h, static, tx }
    let o := execute a.code c (look a.sto) GAS
    let after (s : Storage) : Account :=
      let ks := (writes a.code c GAS { pc := 0, stack := [], mem := fun _ => 0, sto := look a.sto } [] ++ a.sto.map (·.1)).eraseDups
      { a with sto := ks.map fun k => (k, (s (BitVec.ofNat 256 k)).toNat) }
    match o with
    | .stop s => ("1", none, after s)
    | .approve n s => ("1", some n, after s)
    | .unsupported b => (s!"UNSUPPORTED-{b.toNat}", none, a)
    | _ => ("0", none, a)
  else ("?", none, a)

structure F where
  frame : Frame
  via : String

def update (as : List Account) (a : Account) : List Account := as.map fun b => if b.addr = a.addr then a else b

def frameLoop (sender : Addr) (sig : Vector Byte 40) (covers : Bool) (fs : List F) (as0 : List Account) : List String := Id.run do
  let mut as := as0
  let mut approved := false
  let mut payer := false
  let mut status := ""
  let mut i := 0
  for f in fs do
    if f.frame.mode ≠ 3 then
      if f.frame.mode = 2 ∧ ¬ approved then return ["R refused"]
      let tx : FrameTx := { sender, frames := fs.map (·.frame), current := Fin.ofNat 64 i, sigHash := sig, senderApproved := approved, payerSet := payer, covers, nonceMax := false }
      let outer : Addr := if f.frame.mode = 2 then sender else 0xaa
      let target := f.frame.resolved tx
      let (address, caller, data) := if f.via = "-" then (target, outer, f.frame.data)
        else (BitVec.ofNat 160 (wordOf fun i => f.frame.data.getD i 0).toNat, target, f.frame.data.drop 32)
      match as.find? (·.addr = address) with
      | none => return [s!"R unknown account"]
      | some a =>
        let (ok, ap, a') := call a caller data (f.frame.mode = 1 || f.via = "static") (some tx)
        if f.frame.mode = 1 ∧ ok ≠ "1" then return ["R refused"]
        status := status ++ ok
        as := update as a'
        if let some n := ap then
          if n.testBit 1 then approved := true
          if n.testBit 0 then payer := true
    i := i + 1
  if ¬ payer then return ["R refused"]
  return s!"R ok {status}" :: as.map fun a => s!"S {hex a.addr.toNat} {showSto a.sto}"

def answer (block : List (List String)) : List String :=
  let as := block.filterMap fun
    | ["A", addr, code, sto] => some { addr := BitVec.ofNat 160 (num addr), code := bytes code, sto := if sto = "-" then [] else (sto.splitOn ",").map fun kv => match kv.splitOn "=" with
          | [k, v] => (num k, num v)
          | _ => (0, 0) }
    | _ => none
  let fs := block.filterMap fun
    | ["F", mode, flags, target, data, via] => some { via, frame := { mode := Fin.ofNat 4 mode.toNat!, flags := flags.toNat!, target := if target = "-" then none else some (BitVec.ofNat 160 (num target)), data := bytes data } }
    | _ => none
  match block with
  | ["T", n, kind, sender, sig, covers] :: _ =>
    let s := bytes sig
    s!"T {n} {kind}" :: frameLoop (BitVec.ofNat 160 (num sender)) (Vector.ofFn fun i => s.getD i.val 0) (covers = "1") fs as
  | ["P", n, kind, src, _, data] :: _ => match as with
    | [a] =>
      let (ok, _, a') := call a (BitVec.ofNat 160 (num src)) (bytes data) false none
      [s!"P {n} {kind}", s!"R ok {ok}", s!"S {hex a.addr.toNat} {showSto a'.sto}"]
    | _ => ["bad case"]
  | _ => ["bad case"]

def main (args : List String) : IO Unit := do
  let lines ← IO.FS.lines args.head!
  let mut block : List (List String) := []
  for l in lines do
    if l = "E" then
      for o in answer block.reverse do IO.println o
      IO.println "E"
      block := []
    else block := l.splitOn " " :: block
