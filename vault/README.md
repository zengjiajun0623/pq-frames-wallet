# Three keys, any two sign

For hegota-devnet-1 only. Not audited. Use throwaway keys and test money.

An account with one key becomes an account with three, at the same address: phone, agent, paper. Every payment and every
key change needs two different keys of the three. One lost or stolen key moves nothing, and the other two replace it.

| | |
|---|---|
| `contracts/vault.geas` | the account's code: 231 bytes. No owner, upgrade, module or outgoing call |
| `vault/vault.ts` | writes each transaction, reads it back, and refuses anything that is not byte for byte one of its own |
| `vault/cli.ts` | the same from a terminal |
| `vault/chain.ts`, `vault/mutate.ts` | the rules tried on a local chain; the contract broken on purpose |

## From one key to three

One transaction, signed by all three keys. After the approval everything is one atomic batch: deploy the account's own
copy of the code, move the account to it, write the three keys. If any step fails, all of it is undone, the fee is
spent, and the account still has its one key.

The code has no initializer: keys are only ever written by the account itself, so nobody can write theirs first. The copy
is deployed inside the batch because a call to an address without code succeeds. With a shared copy that is missing,
which a lying node can hide, the account would be lost. Only the account itself can deploy its copy, so somebody who sees
the transaction cannot block it by deploying first.

**Send this transaction only as `buildAddKeys` makes it.** A move to the code without the keys locks the account for ever.

## Know before you use it

- **It cannot be undone.** There is no way back to one key and no way to change the code. You can send the money away.
- **The words were on the phone.** The key of the old words becomes the paper key. If the phone was already compromised
  when you made the words or added the keys, the thief has two keys. Adding keys does not repair that.
- **The waiting time is the agent's, not the contract's.** An agent may wait a day before it signs for a new address.
  Phone and paper together do not wait.
- **Losing two keys loses the account.**
- **Compare every new key.** The three signatures on the step to three keys do not protect you: whoever carries the
  draft can put in two keys of their own and sign with them. Only the old key's signature counts, so before it signs, check
  that the phone key and the agent key are the ones those devices show. The same holds for a replacement. The command line
  refuses to sign unless you name each new key with `--new`.
- **The node tells you that an account has three keys.** A lying node can show an account with one key as one with three. So
  a key remembers, in `<key file>.accounts`, the accounts it helped to give three keys. For others it prints a note.
- **A replacement is done when the node says so.** Read the keys from a second node before you destroy an old one.
- **Fees are capped at 0.02 ETH.** Above a base fee of about 19 gwei a key cannot be replaced until fees fall.
- **A half-signed transaction lives ten minutes.** Any other transaction of the account also makes it worthless.
- **leanSPHINCS keys wear out.** Each may sign 130,687 times. The command line counts and stops at 100,000.
- The set of keys is public on the chain, and so is which two of them signed.

## Measured on hegota-devnet-1

| | gas used | gas to validate (limit 100,000) |
|---|---|---|
| one key to three | 2,173,158 | 99,800 |
| payment to an address that has been used | 682,592 | 76,200 |
| replace a key | 1,016,160 | 99,800 |

The validation column is what the transaction declares. The account's own check uses 15,921 of its 24,000.

## How it was tested

`vault/chain.ts` runs about 100 checks against a real client, where "refused" means refused by the block rules, not only by
the mempool. `vault/mutate.ts` breaks the contract in 1 place at a time and expects a check to fail. A reviewer who
did not write the code attacked it on a local chain; what they found in the tools and in the step to three keys is fixed.
Not tested: other clients than Ethrex on the local chain, reorgs, the leanSPHINCS cryptography itself.

`contracts/` follows `account.geas` of ethpandaops/spamoor (MIT, see `contracts/LICENSE`).

## Run it

    contracts/build.sh                        # needs geas v0.3.3; writes vault/code.ts
    MANUAL=1 scripts/local-node.sh            # a local chain without a block producer
    RPC_URL=http://127.0.0.1:18645 node --test vault/chain.test.ts
    RPC_URL=http://127.0.0.1:18645 node vault/mutate.ts
    node vault/cli.ts                         # lists the commands
