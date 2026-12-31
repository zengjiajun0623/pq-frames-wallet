import Vault.Mutants
/-
Test only. `runs_enough` says that the code does what `outcome` says for every input. For every byte of the code and each
of its 255 other values this looks for an input where the changed code does something else: then `runs_enough` is false
for the changed code, so no proof of it exists. Prints the changes for which none of the inputs shows a difference.
-/
open Vault

def differ (sto : Storage) (a b : Outcome) : Bool :=
  let tag : Outcome → Nat
    | .stop _ => 0 | .approve n _ => 1 + n | .revert => 100 | .halt => 101 | .outOfGas => 102 | .unsupported _ => 103
  tag a != tag b || (List.range 9).any fun i => a.storage sto (w i) != b.storage sto (w i)

def claimFrames (ks : List Bytes) (msg : Bytes := List.replicate 40 0) : List Frame :=
  ks.map fun k => { mode := 3, flags := 0, target := some LEANSPHINCS_VERIFIER, data := 40 :: 40 :: (k ++ msg) }

/-- Keys whose 40 bytes all differ, so that every byte of every word matters. -/
def kk (n : Nat) : Bytes := (List.range 40).map fun i => BitVec.ofNat 8 (n * 50 + i + 1)
/-- Keys that share only the first or only the second word with key `n`. -/
def kHead (n : Nat) : Bytes := (kk n).take 32 ++ (kk 4).drop 32
def kTail (n : Nat) : Bytes := (kk 4).take 32 ++ (kk n).drop 32
def base : Storage := putKey (putKey (putKey (fun _ => 0) 0 (kk 0)) 1 (kk 1)) 2 (kk 2)

def mk (caller : Addr) (data : Bytes) (tx : Option FrameTx) : Call :=
  if h : data.length < 2 ^ 256 then { address := me, caller, value := 0, data, dataSize := h, static := false, tx }
  else { address := me, caller, value := 0, data := [], dataSize := by simp, static := false, tx }
def txx (ks : List Bytes) (last : Frame) : FrameTx :=
  { sender := me, frames := claimFrames ks ++ [last], current := Fin.ofNat 64 ks.length, sigHash := Vector.ofFn fun i => BitVec.ofNat 8 (i.val + 100),
    senderApproved := false, payerSet := false, covers := true, nonceMax := false }

def inputs : List (Call × Storage) :=
  let subsets : List (List Nat) := [[], [0], [1], [2], [0, 1], [0, 2], [1, 2], [0, 1, 2]]
  let verifies := (subsets.flatMap fun s => [1, 0, 2].map fun m => (mk ENTRY_POINT [] (some (txx (s.map kk) (approveFrame m))), base))
    ++ [(mk ENTRY_POINT (0 :: kk 3) (some (txx [kk 0, kk 1, kk 3] (approveFrame 1))), base)]
  let write (ks : List Bytes) (d : Bytes) (caller : Addr := me) :=
    (mk caller d (some (txx ks { mode := 2, flags := 0, target := none, data := d })), base)
  let good := [0, 1, 2].map fun s => write [kk 0, kk 1, kk 3] (BitVec.ofNat 8 s :: kk 3)
  let near := (List.range 3).flatMap fun n => [write [kHead n] (0 :: kHead n), write [kTail n] (0 :: kTail n), write [kk n] (0 :: kk n), write [kk n] (2 :: kk n)]
  let odd := [write [kk 3] [], write [kk 3] (3 :: kk 3), write [kk 3] (4 :: kk 3), write [kk 3] (129 :: kk 3), write [kk 3] ((0 :: kk 3) ++ [0]),
    write [kk 3] ((0 :: kk 3) ++ [9]), write [kk 3] ((0 :: kk 3).take 40), write [kk 0] (0 :: kk 3), write [kk 3] (1 :: kk 3) 0xbad#160,
    write [kk 3] (1 :: kk 3) 0xab#160, (mk me (0 :: kk 3) none, base), (mk 0xbad#160 [] none, base)]
  verifies ++ good ++ near ++ odd

def main : IO Unit := do
  let want := inputs.map fun (c, s) => (c, s, outcome c s)
  for (c, s, o) in want do
    if differ s o (execute code c s 400) then IO.println "the real code differs?!"
  let mut same := 0
  for i in List.range code.length do
    let mut quiet : List Nat := []
    for v in List.range 256 do
      let b := BitVec.ofNat 8 v
      if b ≠ code.getD i 0 then
        let m := code.set i b
        if ¬ want.any fun (c, s, o) => differ s o (execute m c s 400) then quiet := v :: quiet
    if ¬ quiet.isEmpty then
      same := same + quiet.length
      IO.println s!"byte {i} ({(code.getD i 0).toNat}): no difference seen for {quiet.reverse}"
  IO.println s!"{code.length} bytes, {code.length * 255} changes, {same} without a visible difference, {inputs.length} inputs"
