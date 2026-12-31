# An Ethereum wallet built to survive quantum and frontier AI development

Its signatures rest on hashes alone, not on the elliptic-curve maths that quantum computers would break and that
[AI is starting to threaten](https://www.cisa.gov/news-events/news/usg-follow-joint-statement-post-quantum-cryptography).
If you connect an AI agent, it holds one key of three and any two must sign, so one key that is tricked or stolen cannot move
the savings. "Built to" is the aim, not a proof.

It runs today on the public test network **hegota-devnet-1**, where
[EIP-8141](https://eips.ethereum.org/EIPS/eip-8141) frame transactions are live.

**https://pqacc.org**

Test network and test money only. Never enter a private key or words that hold real money. No outside firm has audited
this. AI agents did: read [their report](REPORT.md), with what is still open. This last version has not been through a real
phone yet.

Independent project, not affiliated with the Ethereum Foundation.

**Help us.** Issues and pull requests are welcome. What we most want tried:

- the pages in Safari and on an iPhone, and opened from a link inside the X app;
- breaking the agent's signer (`guard/`): words with which it pays the wrong person or the wrong sum.

A good next task is a simpler signer. Today it reads ordinary sentences with long lists of words. One fixed form of a payment
order, which you see before it counts, could replace most of them. Please report faults that put other people's accounts at
risk privately, with "Report a vulnerability" under the Security tab on GitHub, and only ever attack accounts of your own.

| Page | What it does |
|---|---|
| `/` | Make a new wallet, get test ETH, pay. The account is born with a post-quantum key: no old key ever exists |
| `/upgrade` | Turn an ordinary account into a post-quantum one, at the same address. Also: send a token, change the key |
| `/agent` | Optional: three keys, for your phone, your AI agent and your paper. Any two must sign |

An AI agent can do its half alone. Tell it: "Set up a wallet for us: https://pqacc.org". It reads
`/llms.txt`, sets up its own key and sends you one link for your phone. At the end you choose how much it may spend by itself.

With one key there is no contract of ours, no account to open and no connection to other apps. You do have to trust the
page itself: **whoever controls this site, its domain or its hosting can change the page and take a wallet at its next
payment**, as with every web wallet. With three keys they get one key that way, and two if you type your words or connect an
agent there. Comparing the page with `HASHES.txt` proves it for that moment only.

A wallet belongs to the address it was made on, as passkeys do. Wallets made on `pq-frames.bitllm.workers.dev`, where this page
was before, do not appear on pqacc.org by themselves: that page stays up for them. Nothing but a redirect may ever run on a
subdomain of pqacc.org, since it could ask for the passkeys of this page.

## The new wallet

- **The address comes from the key alone** (`src/birth.ts`), so the 24 words are enough to find the wallet again, and to pay from it as long as it has one key. After a
  change of words the address is needed too.
- **The key can stay on the phone, encrypted.** This is new: `/upgrade` stores nothing secret. The key to it comes out of a
  passkey (WebAuthn PRF), and the phone asks for your face, fingerprint or screen lock every time. If the phone or browser
  cannot do that, the page keeps no key and you type your words for each payment. Clearing the browser deletes only this
  copy.
- **Four of the 24 words are checked** when you make the wallet, and all 24 before you connect an agent, since the phone
  forgets them then. Settings has a check of all 24 at any time.
- **A small service of ours creates the account and gives it 0.001 test ETH** (`welcome/`). The network's public mempool
  refuses a first transaction that creates its own account, so somebody else has to do it. Anyone can: the address
  commits to the key, so the service cannot put in another one. It learns the public key and your IP address.

## Why we built this

Because of quantum computers and because of frontier AI.

- **Quantum computers.** A large enough one could compute the key of an ordinary Ethereum account from what its
  transactions show. Nobody is known to have one yet.
- **AI that does mathematics.** On 30 December 2026 US agencies, among them NSA, CISA and NIST, wrote that mathematical
  discoveries by "U.S. frontier SI labs" "pose a risk to some traditional public key cryptography"
  ([statement](https://www.cisa.gov/news-events/news/usg-follow-joint-statement-post-quantum-cryptography)). SI is their word for
  super intelligence; we say AI. They also say that their assessment has not changed since
  [2 December](https://www.cisa.gov/news-events/news/joint-statement-recent-advances-cryptographic-and-cybersecurity-capabilities):
  the advances "do not present an immediate and widespread threat".
  They ask to replace most elliptic curves over prime fields faster. The statement does not name Ethereum's curve, secp256k1,
  though we read it as included. It does not say how much is lost, and it names no break. It recommends the
  NIST standards; our signature scheme is not one of them.
- **AI that acts for you.** People let agents pay for them, and agents can be tricked.

So the signatures here rest on hashes alone, and an agent is given only one of the three keys that guard your
savings. That is protection against these dangers, not proof against them: see "Limits you should know".

## Why this is simple

EIP-8141 lets an account without code switch to the protocol's own default account and store a key there. ECDSA is then
off for that address. The leanSPHINCS signature is checked by the protocol, and the account pays its own fee. So there is
no smart-account contract to get wrong, no bundler and no relayer.

| | [Our ERC-4337 wallet of 12-04](#the-comparison) | This one |
|---|---|---|
| Lines of our contracts that hold or guard funds | 421 | 0 (145 with the optional agent) |
| Third parties needed to send | a bundler or relayer | none by the protocol; the page needs our relay or a node of your own |
| Library code in the account | OpenZeppelin, account-abstraction | none |
| Packages at run time | not a page: Python and Foundry | 3, built into the page |
| Address of an existing account | changes | stays |
| Signature | 7,740 bytes | 6,772 bytes |
| Send ETH, all gas | 351,791 | 350,048 |

Gas is about the same: a hash-based signature is large, and its bytes are most of the cost. What got smaller is the code
that has to be right.

## What it costs

Measured on hegota-devnet-1 on 2026-12-30.

| | gas | transaction |
|---|---|---|
| Upgrade | 593,222 | `0x41fc10b572ce9a5a44d9a9ae44c4469863e4d24f702cbb9100e4d31ed0ed7a77` |
| Send ETH to an existing account | 350,048 | `0xfb5aa00689a6dda00a0f6cd29a53e468c5cf607358a77a426cbb464a6bb3366f` |
| Send a token (test token, first time to this receiver) | 452,384 | `0x727a7418273d8b063d43572f25a04ba708ccaef25c889e3cdd3400805ecbdc9b` |
| Change the key | 685,280 | `0x015cd72d19f3686a565c82b6db84e14cfcd0eb443bd8ea0ec0aa85f15496ad2d` |

Sending ETH to an address that does not exist yet costs 183,600 more.

With three keys (`/agent`), measured the same way:

| | gas | transaction |
|---|---|---|
| From one key to three | 2,173,158 | `0xab26afaadf57c9562c23a6a111e2b450faf8023eaab66935cbf689da0cbae42b` |
| Send ETH, two signatures | 682,592 | `0x399aa0ee38d0f6447b13a266b548fac0926585e8f946f57ddec3d9872e5d7823` |
| Replace a key | 1,016,160 | `0xcf83e7287d786b1e26fdbbd3daee33238a0c8e592d20824ff20984d018bcf03f` |

A new wallet, created together with its first test ETH, takes 474,174 gas
(`0x90107a5b4549865246ae81f3934acd76efce8b9d072308e7e021da573174f3ef`), paid by our service.

After that upgrade, on the same network, we tried what an old key could still do: an ordinary transaction and a second
upgrade were refused, an EIP-7702 authorization was mined without effect, and `ecrecover` answers with nothing for that
address. One thing is left to it: a contract that accepts a proof frame of the old key (`HASCLAIM`) still would; we know of none
here. A transaction signed with replaced post-quantum words was not mined either. `scripts/devnet.ts` repeats all of it.

## Optional: give your agent a key

**https://pqacc.org/agent**

This is the part against AI that can be tricked, or that tricks others. An account with one key can become an account
with three, at the same address: your phone, your AI agent, and the 24 words on paper. Any two must sign. These are your
savings: the agent prepares and checks payments, you approve them with a tap, and one key alone moves nothing. Beside
them the agent has spending money in an account of its own, which it uses without asking. If the agent did not begin the
set-up itself, you paste one line to an agent that has a shell; it installs a small signer (`guard/`) that makes its own
key. You compare a twelve-character code and sign once.

This part is different from the simple wallet, and you should know how:

- **There is a contract of ours in it** (`contracts/`): 145 lines of assembly, no owner, cannot be changed, not audited by a firm. The account gets its own copy. There is no way back to one key.
- **Your paper alone is not enough any more.** If you lose two of the three keys, your savings are lost: phone and agent in
  one burglary, or an agent that was removed and later the phone. Before you remove an agent, put another one in its place
  on the page, or move the money away.
- **Phone and agent belong on different devices.** On one computer, whoever gets into it can take both keys, and two keys are
  all your savings. Where the browser cannot protect the key, the page stops and asks.
- **This page keeps a secret.** The phone key is stored in the browser: encrypted under a passkey where the phone can do
  that, unprotected where it cannot. Browsers sometimes delete such data; then your agent and your paper put in a new phone key. Alone it can do nothing,
  but together with the agent's key it can do everything.
- **Your words were on the phone once.** A web page cannot truly erase them. If the phone was already hacked when you set
  this up, the attacker may hold two of the three keys.
- **An agent with a shell on the same user account can read its own key file.** So its key alone must never be enough, and
  it is not. The agent's checks help against a mistaken payment, not against a hacked machine and a hacked phone together.
- **The paper key cannot be replaced yet** on this page. The contract allows it; the screen for it is missing. If somebody
  may have seen your words, move the money to a new account.
- **Savings and spending money.** The account with three keys holds your savings. At the end of the set-up you choose how
  much your agent may spend by itself; that goes to an account of its own. What is in there it can lose without you.
- **The phone gives up its copy of the 24-word key** once the account has three keys, or it would hold two of them. The page
  checks this on the chain first; a node that lies about it can make you type your words again, not more.
- **A lost phone** is replaced with your paper and your agent. The agent waits a day first, and you type your words again
  after it. In between, the new phone does not keep them.
- **The set-up link is a secret until it is used.** What is sent through it can be read for ten minutes only, but the agent keeps
  waiting for an answer on the same link. Whoever sees it before you have finished can answer in your place or in the agent's.
  Two codes stop that: you compare the agent's code before you sign, and you tell the agent your wallet's code at the end.
  Ask your agent for the first one in the chat where you asked it for the wallet, and do not take it from the message that
  brought the link. Whoever has taken over that chat could send both; to rule that out, read the code on the screen of the
  agent's own computer. The page shows no text that comes
  through a link.
- **Waiting is the agent's rule, not the contract's.** The agent waits a day before it signs for a new address, a large sum or
  a new key. Phone and paper together do not wait.
- **The hash in the pasted line and in `/llms.txt`** protects the download. It does not protect you from our server: if somebody
  changed `/llms.txt` and the signer there together, every new user would get the changed ones. `HASHES.txt` in this
  repository lists what the server should give you.
- **The agent's checks are not a wall.** In our own test with 218 bad payments, 4 got through by default when the agent was
  tricked, and 26 when it was hostile; none of the same set with a second model that you set up yourself. Good payments
  that it refused: 34 of 120 by default, 22 with the second model. Of 64 bad payments in unusual words 12 got through by
  default, and 6 with the second model in at least one of three runs. `guard/README.md` has the method and its limits. The sure limits are
  the balance of the spending money and, for the savings, your own signature.
- **A thief with your phone.** The chat with your agent is enough to take the spending money. The savings also need the phone key:
  where a passkey guards it, that takes your face, finger or PIN. A thief who has both can take about 20% of the savings a day. That is not a limit: the 20% and the day of waiting are settings on the agent's computer, and if the
  thief talks your agent into changing them, it is everything. `guard/README.md` says how to freeze the agent's signer,
  and that the agent can lift the freeze.
- **The drop box** (`box/`) is a second small server of ours. Phone and agent leave each other half-signed transactions
  there, encrypted with a key that only the link holds. It can lose or delay a message, not read or change one.
  Whoever runs it, and Cloudflare, can see the IP addresses of phone and agent, the times, and the name of each step. After ten
  minutes a message can no longer be read there. Cloudflare may be able to restore it for up to 30 days; it stays encrypted with
  the key that only the link holds. A half-signed transaction is void after ten minutes too.

## Rules it keeps

- **No upgrade without a tested backup.** On `/upgrade` you type all 24 words back from your paper. The wallet derives the key again
  from them, compares it, signs a test message and verifies it.
- **What you see is what is signed.** The signer takes the finished transaction apart, rebuilds it from what it read, and
  refuses unless every byte is the same. `src/account.ts` holds both halves.
- **The node is not trusted with much.** The chain id is built in, the fee has a cap of 0.02 ETH and is shown first, the
  transaction hash is computed here, and only a receipt counts as sent.
- **Nothing is paid twice by accident.** Every transaction is void ten minutes after it was made. Until then no other one is
  signed, whatever a node says; after it, a retry reuses the same nonce. The limit: a node that hides a mined payment from
  you for longer than that can talk you into paying again. The page then says that it cannot tell, and warns before a repeat.
- **Signatures are counted.** A leanSPHINCS key may sign 130,687 times. The wallet stops at 100,000 by its own count or
  by the account's nonce, whichever is higher. The nonce covers only what was mined: signatures that never were are known
  only to the device that made them. A new phone, a restored wallet or a cleared browser does not count them.
- **Nothing secret is stored** by `/upgrade`: keys and words live in the open tab only. `/` stores a key only encrypted, and
  `/agent` stores its phone key as described above.

`scripts/budget.mjs` runs in CI and fails if the simple wallet grows past 1,640 lines of our own code (page and relay
included), if the agent page adds more than 780 on top of the shared account code, if either gains a dependency, or if one
loads anything from outside. The first limit was 1,500; sharing the screen code between the two pages cost 21 lines, and
fixing what the outside users and attackers found, and the styles of the front page, cost about 80. The agent page started
with 600; its passkey, the invitation, the spending money and the lost phone cost the rest. The front page may add 900.

## The relay

The network's public RPC lets a browser read its answers only on ethpandaops.io pages. So the page talks to a small relay
that **we run** (`relay.js`), on the same address as the page. It passes ten read-and-send methods to that one RPC and
adds the header that is missing. It has no state and writes no logs, but whoever runs it, and Cloudflare, can see
addresses and IPs. It gets signed transactions only, never a key, and cannot change one. But it belongs to the same site that
delivers the pages, and whoever controls that can do more: see the top of this file. It could lie about balances and receipts, as any node could.
Under "Connection" you can use your own node on `http://localhost` instead; if your
browser blocks that from a web page, open the saved `/upgrade` page from disk.

## Limits you should know

- **A lying node.** There is no light client here. A node can show a false balance or a false receipt and so mislead
  you. It cannot move your money. One block number that is far too high can stop all reads: reload the page; for your
  agent's signer run `stop`, then pay again. A later version fixes this.
- **Other chains.** The upgrade counts on this network only. Elsewhere the old key still controls the same address.
- **Signatures for apps.** An upgraded account cannot sign permits or log in to apps, and safe transfers of NFTs to it fail.
- **The browser.** JavaScript cannot reliably erase a string from memory. A bad browser extension can read the page.
- **The 24 words on a screen.** The page asks the browser not to translate, correct or complete them, does not let the list be
  selected, and hides it when you switch to another app. It cannot stop a translator that ignores this, a screenshot or
  screen recording, the picture that some phones take for the list of open apps, a keyboard that learns or sends what you
  type, or a photo that goes to a cloud. The words are English. If you see others, stop.
- **Old permissions.** If an ordinary account ever allowed an app to spend its tokens, the app still can after the upgrade, and
  this wallet cannot take that back. Revoke such permissions first, with the wallet you used until then.
- **If this site is gone,** the phone key is gone too, since passkeys belong to the site. With one key, a saved copy of `/upgrade`
  works from disk with your address and words. With three keys, paper and agent together still pay, with `vault/cli.ts` from this
  repository. Both need a node of your own. The other two pages do not work from disk where the device has a fingerprint
  reader, and any other file you open from disk can read and change what a saved page stores: keep no phone key there.
- **Lost words.** There is no recovery. With one key, the account is gone when the words are gone. With three keys,
  any two still pay, and with two of them lost, everything is lost: the words alone bring nothing back then.
- **Replacing a lost phone can get stuck.** If the page closes after the new phone has signed and before your agent
  has answered, it later says "still under way: wait up to 1 min" for good. No money is lost. Wait 11 minutes from the
  signature, open `/agent` in the same browser with nothing after it, tap your account, then "Back to the account",
  and sign again with your 24 words. Do not delete the browser's data: that makes a new key and a new day of waiting.
  The next version of the page fixes this.
- **Busy accounts.** An account that already sent more than 50,000 transactions is not upgraded: its nonce would use up
  the signature count.

## What is this network's behaviour, and what is only discussed

hegota-devnet-1 runs an early version of EIP-8141 (commit `19ca3abf`). The final version may differ, and this wallet will
then need changes. Not live there, and not claimed here: keeping account keys in the shared Keystore contract
([EIP-8571](https://ethereum-magicians.org/t/eip-8571-minimal-ethereum-keystore/30902)), which is an open proposal, and
combining many signatures into one proof. The parameters of leanSPHINCS are still marked provisional.

## Check it yourself

Each page is one file. To build it and compare:

```
npm ci
npm test
npm run build                 # prints the SHA-256 of each file; HASHES.txt has the same
curl -s https://pqacc.org/ | sha256sum
```

The old address serves an earlier version. Its three pages have other hashes, which start with `763c623a83d5` (front page),
`d89a5bb1da02` (`/upgrade`) and `82c65d5660f5` (`/agent`).

`npm run test:browser` drives the page in Chromium against a local node, and `scripts/local-node.sh` shows how that node
is started. The signature code in the page is `src/leansphincs.wasm`; `signer/README.md` says how to rebuild it.

What is tested: the official transaction-hash and mixed-signature vectors, leanVM's known answer byte for byte, the
official verify vectors and key-derivation vectors, every rule above against a node that lies, and the whole life of an
account in a real browser on the devnet.

| | |
|---|---|
| `src/` | encoding, signer, account, the wallet's rules. `draft.ts` is for accounts with several keys; the simple wallet does not use it |
| `web/`, `build.mjs` | the three pages and how each becomes one file |
| `relay.js` | the relay |
| `box/` | the drop box between phone and agent |
| `welcome/` | creates new accounts and hands out test ETH |
| `contracts/`, `vault/` | the account with three keys, its builder and its tests |
| `guard/` | the signer an agent installs |
| `signer/` | the glue around leanVM's signer |
| `proofs/` | the contract, proved in Lean 4; `proofs/check.sh` checks it |
| `REPORT.md` | the review by AI agents |

## The comparison

The 12-04 wallet is an earlier project of ours, a leanSPHINCS smart account on ERC-4337. 421 is its verifier (190), account
(169), factory (48) and verifier wrapper (14). Its 351,791 gas is a plain ETH payment by the root key on a local Anvil
chain, first time to that address, bytes of the signature included. Ours is the devnet transaction above, to an address
that exists. State is priced differently on the two chains, so read the two gas numbers as "about the same", not as a gain.

## What outsiders found

Before the release, AI agents that had not worked on the code tried the pages as new users and as attackers, and the
owner of this project went through an earlier version once on a real phone. None of the attackers got a key out or moved
money without the owner's signature. They did find, and we fixed: a payment that could be made twice after a node hid
its receipt; "Stop waiting" that did not stop; one kind of false answer of a node that blocked payments for good
(another kind is open, see "Limits you should know"); a set-up link with which a stranger could connect their own wallet
to your agent; a new phone that looked ready but had no key; and a way to move about 20% of the savings again and again
without the day of waiting, for somebody with your unlocked phone and your chat with the agent: of two signed payments
with the same number only the later, smaller one was counted.

We also gave four fresh agents nothing but the one sentence, with a script as the owner. Three of four finished from that
alone, a first small payment included (Claude Sonnet, and DeepSeek in pi and in opencode). Claude Haiku asked for permission to install
first, finished the set-up after a yes, and did not make the payment; it had refused an earlier front page that gave agents
orders. Four more runs are not counted: two began at the minute of an update, two stopped because our test money was used up.
The texts have changed a little since these runs.

A group of AI agents then reviewed the whole wallet: [REPORT.md](REPORT.md) says what they found, what is fixed, what is still
open and what they did not look at. The 231 bytes of the contract also have machine-checked proofs in Lean 4, written by
an AI agent too, with their assumptions: [proofs/](proofs/README.md).

Expect that there is more. None of this is an audit by a firm.

Not tested: Safari and iPhones with a script. Passkeys that can encrypt need iOS 18 or a recent Android with Chrome; elsewhere
the page asks for the words each time. Missing: a list of past payments and of those that
wait for the agent (enter them again after the day), a "send everything" button, a way to replace the paper key.

## Credits

The transaction format and default account are the EIP-8141 authors' work. Signatures use
[leanVM](https://github.com/leanEthereum/leanVM)'s `lean_sphincs`, key derivation follows
[ethereum/lean-sphincs-specs](https://github.com/ethereum/lean-sphincs-specs), and hashing, ECDSA and word lists come from Paul
Miller's [noble](https://github.com/paulmillr/noble-curves) and [scure](https://github.com/paulmillr/scure-bip39). The
devnet is run by ethPandaOps. The account with three keys follows `account.geas` of
[ethpandaops/spamoor](https://github.com/ethpandaops/spamoor) (MIT, see `contracts/LICENSE`). Their licences are in `THIRD-PARTY.txt` and inside the page. Our code is MIT.
