# What an owner relies on

Written from README.md and the header comment of `contracts/vault.geas` only, before reading any instruction
(2026-12-30; sha256 of the file af439b3d...ddfdb). If the bytes do something else, that is a finding; this file is not edited to fit.

E1. A transaction is approved in a VERIFY frame only if at least two of the three stored keys, in different slots, signed
    this very transaction. One key alone, whatever it sends as calldata, is never enough.
E2. If two stored keys signed it and there is enough gas, it is approved. The owner is not locked out.
E3. A key changes only through a call from the account to itself (so: a transaction two keys approved), with data
    slot (1 byte, 0..2) || new key (40 bytes).
E4. That call changes only that slot (words 2i and 2i+1), to exactly the new key.
E5. The new key has signed the transaction too.
E6. The new key is not in the vault already. So the three keys always differ and one key never counts twice.
E7. Any other call takes ether, does nothing, changes nothing. In particular a plain ETH transfer to the account works.
E8. No owner, upgrade, module, delegatecall, outgoing call, create or selfdestruct.
E9. Nothing left in storage by an earlier delegate matters once all three slots are written in the birth batch.
E10. Key i is in storage words 2i (first 32 bytes) and 2i+1 (last 8 bytes, then 24 zero bytes).

Open questions to answer from the bytes
Q1. What if a stored slot is empty (all zero)? Can "key zero" be claimed as signed?
Q2. What does "approve" cover: only execution, only payment, or both? Can one key get the account to pay gas?
Q3. Extra or missing calldata bytes, slot byte 3..255, value sent with a key write.
Q4. Replacing a slot by the key it already holds: refused (in the vault already)?
Q5. Can a VERIFY-mode entry be reached with a caller other than the entry point, or a key write in a VERIFY frame?
Q6. Birth: during the batch slots may hold leftovers of an earlier delegate. Does the duplicate check meet them?
