# The three-key account, proved in Lean 4

Machine-checked proofs about the exact 231 bytes in `../vault/code.ts` (built from `../contracts/vault.geas`), the code of an account
with three keys: any two of the keys can act, one alone can do nothing. Test network, test money.

The proofs and the tests here were written by an AI agent that had not written the contract. A second one checked that the statements say what
this page says. No human expert has audited either.

## Check it yourself

Install [elan](https://lean-lang.org/install) (it fetches the right Lean) and python3, then:

    ./check.sh

It compares the proved bytes with `../vault/code.ts`, builds every proof from nothing in an empty folder, runs Lean's kernel a second time on the result, and fails if any
declaration uses an axiom that is not Lean's own. About a minute; no other library is needed. What Lean cannot check for you is whether the statements mean what you want: a weakened
statement or a wrong opcode in the model would still pass. For that read, in this
order, `Vault/Frames.lean` (the new opcodes), `Vault/Evm.lean` (the old ones), and the definitions and statements in
`Vault/Theorems.lean` and `Vault/Creation.lean`.

**Trust in the check itself.** `check.sh` holds the sha256 of every file it uses and refuses any other, so it is the one file to read, or
to compare with a copy from a source you trust. Who can change `check.sh` can make it say anything. It does not look at how the wallet uses
`../vault/code.ts`: that is `creationOf` in `../vault/vault.ts`. To be sure about an account on the chain, compare the code it
delegates to with the bytes in `Vault/Code.lean`.

## Assumed, not proved

These are outside the contract. If one of them is wrong, the theorems do not help.

- **The signature scheme** (leanSPHINCS) cannot be forged. That holds for a limited number of signatures per key (130,687); no
  protocol rule and no contract counts them, only the wallet's tools do. And **the protocol checks every proof frame** before any code runs.
  In the proofs "a key signed" means: the transaction carries such a proof frame.
- **The signature hash stands for one transaction**: SHAKE256 has no collisions, the client computes it as the EIP says, and
  chain id and nonce stop a replay.
- **The client follows EIP-8141** (19ca3abf): only the protocol calls as `0xaa`; only a SENDER frame calls the account as itself,
  and only after the account approved; a failed batch is undone whole.
- **The account runs this code and goes on running it**, and only its own code writes its storage. The code has no instruction that
  changes it. That the creation code returns these bytes is proved; assumed are the factory that runs it, the set-delegate frame that moves
  the account to it, that ORIGIN in a frame is the frame's caller, that a failed birth batch is undone whole, and that the old ECDSA key is off (`0xef0101`) and stays off. The
  wallet's own chain test (`../vault/chain.test.ts`) tries these on a real client.
- **At birth one key decides.** The old single key approves the birth batch. The three new keys must sign too, but nothing on the chain
  says whose they are: who can slip two keys of their own into the draft owns the account. Comparing the keys is up to the people
  and the tools. Token allowances given before birth also live on.
- **What a transaction does** is not the contract's business. Two keys that sign a bad transaction get it. The web page, the
  agent's signer and the people compare what they sign.
- **The 24 hour wait and all spending limits are kept by the agent's signer (`../guard/`), not by the contract.** The code has no
  instruction that reads time, balance or amounts. Phone and paper together do not wait.
- **The model of the opcodes** is right: `Vault/Frames.lean` (new opcodes, about 80 lines) and `Vault/Evm.lean` (old ones, about 180).
  Tested against the client, see below.
- **Gas in numbers.** The proofs hold for every amount of gas and say that 166 instructions are always enough. That the wallet's
  limit of 24,000 pays for the check is measured (15,921, by the wallet's own tests), not proved.

## Proved (`Vault/Theorems.lean`, `Vault/Creation.lean`)

For every calldata, value, caller, set of signers, storage and amount of gas, unless a line says otherwise.

| | in words | theorem |
|---|---|---|
| 1 | The account approves only in a VERIFY frame, only execution and payment together, and only if two different slots hold keys that signed this transaction. (Slots without rubbish behind the key; true after birth and for ever, see 3.) | `approve_needs_two` |
| | For an account after birth: the two keys are different keys, the frame is for this account, and the account is the sender. | `approve_two_keys` |
| | With two such keys and enough gas it does approve, if the protocol's own conditions hold (it is the sender, the frame allows it, it can pay, nobody approved before). | `two_keys_approve` |
| | With fewer, the frame fails, and the transaction is invalid. | `fewer_than_two_fail` |
| 2 | If a call changes storage at all, the account called itself with `slot 0..2 \|\| 40-byte key`; that key signed too and was in no slot (slots without rubbish, so always after birth); exactly the two words of that slot change, to exactly that key. | `change_means`, `putKey_means` |
| | And such a call with enough gas does write the key. | `replace_works` |
| 3 | If the three writes of the birth batch succeed, slots 0, 1, 2 hold exactly those three keys, all signed, all different, none zero, whatever an earlier code left in storage. | `birth` |
| | From then on, after any number of calls by anybody, there are three different keys. | `good_for_ever` |
| 4 | Every run ends (166 instructions are enough). No run reaches a CALL, DELEGATECALL, CREATE, SELFDESTRUCT or any opcode outside the model; the bytes contain none. | `always_ends`, `no_other_door`, `only_these_opcodes` |
| | With enough gas, a call by anybody else, or a DEFAULT frame, stops and changes nothing. (Without, it fails and changes nothing.) | `others_do_nothing`, `other_frames_do_nothing` |
| | A call from itself with data that is short, long, empty, or names slot 3 to 255 reverts (or runs out of gas). | `odd_data_reverts` |
| 5 | The creation code deploys exactly these 231 bytes, and only when ORIGIN is the account it was made for; otherwise it reverts (gas for 20 instructions is enough). Five more opcodes, defined in that file, are trusted for this line; they were not in the comparison below. | `creation_means` |

Assumed about the birth batch: the account already runs this code; the three calls are calls of the account to itself with
data `0||k0`, `1||k1`, `2||k2`, in this order; all three succeed (the batch is atomic, so otherwise only the fee is spent).

`#print axioms` (`Vault/Axioms.lean`, printed by `check.sh`): each uses only `propext`, `Classical.choice`, `Quot.sound`, Lean's own
three. No `sorry`, no own axiom, no `native_decide`.

## Found

Nothing in the contract that lets one key do anything. Worth knowing:

- **The account cannot pay itself.** A call from itself with no data is a malformed key write and reverts. The wallet already
  refuses to build that payment, so only another tool would notice. `EXPECTATIONS.md` E7 said "any other call takes ether": true
  for calls from others only.
- If an earlier code left exactly one of the new keys in the storage words 0 to 5, the birth batch can fail. Only the fee is lost; change
  the single key first, or take other keys. Very unlikely.
- Rubbish behind a stored key (the last 24 bytes of its second word) would turn the question "did it sign this transaction" into
  "did it sign this fixed message". The birth batch and every key write store zeros there, and this is proved (`Good.clean`).

Questions from `EXPECTATIONS.md`, answered by the proofs: an empty slot never counts as signed; approval is always for execution and
payment together, so one key cannot even make the account pay a fee; value sent with a key write changes nothing; writing a key into
the slot it is already in reverts.

## Does the model match a real client?

Yes, on every input tried: **760 transactions, 0 differences** (`test/run.sh`, seed 7) between the model and ethrex 4ee3793, the client and
image of the test network, on a chain of our own. Real leanSPHINCS signatures, blocks built and imported by the node.

- 600 transactions of 300 vaults: right and wrong sets of signers, empty slots, a key in two slots, rubbish behind keys, wrong approval
  flags, too little money; 273 refused, 327 accepted. In them 1,580 frames that call vaults: the approval, calls from itself, DEFAULT frames, through other
  contracts (CALL and STATICCALL), with right, short, long, random data and slots up to 255. Storage changed in 102 cases.
- 1,200 random programs over all opcodes of the model, new ones included, with operands at the edges (534 fail, 666 succeed).
- 60 ordinary transactions: strangers, and accounts whose old key still works calling themselves with key data.

A second, smaller run (`SEED=11 N=40`, 102 transactions) also shows 0 differences.

Compared: accepted or refused, the status of every frame, the storage afterwards, and that the node's tracer saw no write elsewhere.
The comparison notices errors: with each of the 12 broken versions in the model (`test/broken.sh`) it finds 8 to 427 differences.
Not compared: gas, the 2^64 - 1 nonce, a key write inside a STATICCALL of the account to itself (it cannot happen), other clients.

## Do the theorems have teeth?

`Vault/Mutants.lean`: the theorems written as properties of any code; the vault has them, and each of 12 versions broken on
purpose loses one, proved with a concrete input (they aim at the five main properties, not at every line of the table): one key is enough; a slot counted twice; any frame approves; another
verifier; anybody writes a key; the new key need not sign; the new key is not compared with slot 1; slot 3; any length; second word in the wrong
place; a DELEGATECALL for strangers; all three keys needed.

**One changed byte.** `scripts/code.py --check` compares the proved bytes with the wallet's build and fails on any difference; run it
before a build. `Teeth.lean` goes further: it tries all 58,905 ways to change one byte. For 58,812 of them one of 52 inputs shows behaviour
that the proofs exclude, so the theorem `runs_enough` is false for that code. For the other 93 these inputs show no difference. Some of
those cannot matter (the last STOP replaced by a JUMPDEST, for instance); the 93 were not examined one by one.
(Do not run `lake build` on changed bytes without a memory limit: Lean searches for a long time and took 17 GB.)

## The other checks

    test/run.sh                                  # the model against a real client; downloads its genesis file and image
    test/broken.sh                               # the same with the broken contracts in the model: each has to differ
    lake exe teeth                               # one changed byte; takes several minutes
    python3 scripts/mutants.py .. <geas v0.3.3>  # `../contracts/vault.geas` assembles to the proved bytes; writes the broken versions again

`test/run.sh` needs docker, curl, internet and `npm ci` done in the wallet's folder (without npm: `docker run --rm -v "$PWD/..":/w -w /w node:26-slim
npm ci`). It uses ports 28645 and 28651 and replaces a container named `vault-proof-ethrex`; the client's image is pinned by its hash. `check.sh` does
not look at the source of the contract, only at its bytes; for the source use `mutants.py`, with geas from `go install github.com/fjl/geas/cmd/geas@v0.3.3`.

After a change of the contract: `python3 scripts/code.py` writes the new bytes into `Vault/Code.lean`, `python3 scripts/pin.py` the new hashes into `check.sh`. The proofs in `Vault/Blocks.lean` and
`Vault/Paths.lean` then have to be redone.

| file | |
|---|---|
| `EXPECTATIONS.md` | what an owner relies on, written before the code was read |
| `Vault/Frames.lean`, `Evm.lean`, `Code.lean` | the model and the bytes: to be trusted, so read them |
| `Vault/Theorems.lean`, `Creation.lean` | the statements |
| `Vault/Bytes.lean`, `Blocks.lean`, `Paths.lean` | steps on the way; Lean checks them |
| `Vault/Examples.lean` | the reviewer's: the hypotheses can be met |
| `Vault/Mutants.lean`, `MutantCode.lean`, `Teeth.lean` | the contract broken on purpose |
| `Replay.lean`, `test/` | the comparison with a client |
