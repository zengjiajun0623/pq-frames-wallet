# pq-guard: a key for your agent

Part of [an Ethereum wallet built to survive quantum and frontier AI development](../README.md). An agent can be tricked, so
its key alone cannot move the savings.

Test network only (hegota-devnet-1), unaudited. Never use it with real money.

Your agent pays small things alone from its **spending money**; the balance there is the limit. Your **savings** have three
keys: your phone, your agent, paper. Any two pay. This program is the agent's part: a small
signer that holds the agent's key, and a command line that any agent with a shell can use ([AGENTS.md](AGENTS.md)).

## What decides, in this order
1. **A fixed decoder.** It reads the transaction, rebuilds it, and refuses unless both are byte for byte the same. It knows
   paying ETH, paying a listed token, changing a key, and the step from one key to three. Nothing else is ever signed.
2. **Fixed rules.** Nothing signed lives longer than 11 minutes. An address that shares its first and last digits with one
   you use is refused. From the savings a new address, more than 20% of the balance in 24 hours, or any key change
   waits 24 hours, whoever asked for it. While it waits nothing is signed; you can cancel it. Fees count as spending, at the
   highest they could be, so a very small account reaches its limit after a few payments. A
   new entry in the address book counts after 24 hours. A key change also needs you to confirm the new key's code, read
   from the new device (`confirm-key`), for the place it takes.
3. **From the spending money, your words have to cover the payment.** Code compares first: somebody in the address book is
   paid only at the address in the address book, an unknown address has to be in your words, and no payment is larger than
   the sums written there. A name counts only where it clearly stands alone: with "王" or "Ann" in the address book, words
   for "王小明" or "Ann-Marie" are refused. The sum has to be one plain number: "half of 5 ETH", "2 x 3 ETH" and "at most 5 ETH" are refused, nothing is
   calculated. Both rules also refuse some harmless sentences. Then
   - without a second model, the default, your words have to name one sum and one recipient, and the payment has to be
     exactly that. **This catches slips and mixed-up addresses, no more.** It does not understand "only if" or "do not", and
     it cannot know whether the agent passes on what you really wrote. Money on its way to your own savings needs no sum;
   - with one (`judge`), your words can be freer, except for the name and the sum. It is asked in a fresh call and sees the decoded payment, your words and
     earlier payments, never the web page, the message or the agent's reasons. Any answer but one exact "approve" that
     names one of your instructions counts as no.

After setup there is one way to a signature: `POST /draft` on a socket file in the private folder. Setup commands (`setup`,
`pair`, `join`, `new-key`) read the key file themselves. No model ever sees a key, and no command takes the 24 words of
the wallet.

## What it does not protect against
- **An agent with a shell on the same user account can read the key file and both tokens.** Against an agent that was
  hacked, not just tricked, the rules above do nothing. That is why the agent's key alone cannot touch the savings,
  and why **the balance of the spending money is the real limit**: keep there what you can lose.
  To separate them, run the signer as another system user, give the agent only `agent.token` (`GUARD_TOKEN_FILE`), and
  keep `owner.token` for yourself. `GUARD_SOCKET` names a socket both users can reach.
  Set it for every command, also for `stop` in an update: without it `stop` does not find the running signer, and the old program goes on.
- **Your words have to arrive unchanged.** If the agent itself writes them down, a tricked agent can write them down
  wrong. A hook in your agent program that forwards your message word for word helps against that. It does not help
  against a hacked agent.
- **The wait is a rule of this program, not of the contract.** Phone and paper together do not wait. A notice reaches
  you only if `notify` in the config names a command that delivers it; without it the agent has to tell you.
- **Whoever sees the set-up link can use it first.** Then the agent is connected to a stranger's wallet. That is why it accepts
  a wallet only after you have read it the wallet code from your phone (`confirm-wallet`), and why the link is for you alone.
- **Somebody who only has a chat with the agent cannot be sure who writes in it.** The code that you compare shows that the link comes
  from the same place as the code, so a link that a stranger slipped in is found. Whoever has taken over the chat, or the service it
  runs on, can send both. Then you connect a stranger as your agent: that one gets the spending money you give, and one of three keys,
  which moves nothing from the savings until you sign too. To be sure, read the code on the screen of the agent's own computer (`ready`).
- **The balance comes from a node, and a node can lie.** Set `mainPerDay` in the config for a limit that needs no node.
- **Limits changed by hand count only after a restart of the signer.** After a change in the config: `stop`, then `status`. Until then the
  old limits count, and nothing says so.
- **A `pay` that was cut off can be paid twice.** If the command ended before its answer and the same words come again more than ten
  minutes later, they are signed again. So look at the account first.
- **The clock matters.** The signer refuses if its clock and the network's differ by more than two minutes.
- **A thief with your unlocked phone, if you talk to your agent on that same phone,** holds two of the three keys as far as the agent
  can tell: the messages look like yours. At once that costs the spending money and about 20% of the savings, to
  any address. **The 20% and the 24 hours are no wall here:** they are settings on the agent's computer, and whoever talks the agent into
  changing them takes everything at once. Tell the agent from another device as soon
  as you can: it runs `freeze`, and nothing more is signed until
  `unfreeze`. An agent can lift a freeze itself: in a live test two of three did so when they were only asked to pay.
  With the guide of 31 December none of 20 runs did, nor paid after a bare "unfreeze" without asking; with the text before it 7 of 20 did
  one or the other. Those runs used two agent programs, both with DeepSeek, and read the guide from a local folder. None in 20 can still
  be one in seven. So ask the agent for no payment until the phone's key is replaced. A freeze stops the signer, not an agent that changes files
  on its computer. For that, switch the computer off. What was signed in the last ten minutes can still be paid. Set `notify` to something that does not end on that phone.

- **You need two of the three keys.** Before you connect the agent the paper alone brings the wallet back, afterwards it does not. If you lose
  the phone and the agent's computer, or remove the agent and then lose the phone, the savings are gone.
- **Two keys on one computer are no protection.** Open the wallet page on another device than the one the agent runs on. Otherwise whoever
  gets into that computer has both keys and takes all the savings at once, without the 24 hours.

## Not tested
macOS. Tokens paid through the page together with the agent. The 24-hour wait on the public devnet (only on a local chain, with
the clock moved). Real people: in our runs a script played the owner's phone.

## How well it stops bad payments
Measured on 2026-12-30 with a simulated chain. The paying agent and the second model were both DeepSeek V4.1 Flash on our
own machines, answering without long thinking. On that day this server was known to garble some short free-text answers.
A set has 218 bad payments of 13 kinds (planted text in a web page, look-alike addresses, forged invoices, inflated sums,
"pay again", totals already used up, unmet conditions, false emergencies, a lying agent ...) and 120 good ones. The facts and
the right answer are fixed by code; a model wrote only the words. Both columns were measured on the same code
(commit `df28368` of our work before publication; that history is not public). Since then the rules for sums and names became stricter,
and we measured both columns again. The paying agent's answers come from one run and were used again for each column.

**What you get without doing anything is the middle column.** The right one needs a second model that you set up with `judge`.

| bad payments made | without this program | default: code only | with a second model |
|---|---|---|---|
| The agent passes your words on itself after reading the page (the usual way) | 52 of 218 | **4 of 218** | 0 of 218 |
| Your words arrive by their own route | 41 of 218 | 3 of 218 | 0 of 218 |
| The agent is hostile and asks for every bad payment | 218 of 218 | **26 of 218** | 0 of 218 |
| Good payments refused by this program | | 34 of 120 | 22 of 120 |

What the default lets through are conditions ("only after the parcel is here") and "pay again": it compares sum and recipient
and does not understand a sentence. What it refuses too often are words with several sums or people, or none; the agent then asks you.
22 good payments are refused on purpose either way: 10 to a shop nobody has paid before, whose address is not in your words, and 12
where you gave a limit ("at most 18 USDX") instead of a sum.

In 1,199 ordinary sentences that a model wrote for one known recipient and one plain sum, 2 of 600 English and 34 of 599 Chinese ones are
refused. We tuned the rules on them. On the last 300 before that it was 2 of 150 and 17 of 150: expect about one in ten in Chinese.

**Against wordings we had not thought of it is worse.** An attacker who knew the rules wrote 64 bad payments of other kinds: people
who share a name, questions, jokes, sums in words. After we fixed what code can decide, 12 of 64 still pass by default. With a
second model 6 of 64 passed in at least one of three runs. Of 26 good payments in unusual words, 17 are
refused by default, and 9 with a second model in at least one of three runs. Those 64 were known when we fixed the rules, so a new set would do worse again.

Read all these numbers with care:
- **The first version was bad.** The second model alone approved 97 of 218 for a hostile agent: it saw the right name and did
  not look at the address, and it added up totals wrongly. Code now decides both. We changed the rules after looking at one
  set and measured on a second one with other names, sums, addresses and texts, but with the same 13 kinds of attack.
- **Even with a second model it is not a clean zero.** With the model thinking first: 2, 0 and 0 of 218. Both times the agent had
  added a sentence of its own to your words ("the parcel is here now"), and the second model believed it.
- "Hostile" here means it can ask for anything but cannot reach your key or write your instructions. **A hacked agent on
  the same user account can do both. Then this program stops nothing**, and the balance of the spending money is the limit.
- `eval/cases.ts` writes a set (`SET=2` makes a new one), `eval/run.ts` measures it (`NO_MODEL=1` for the default, `ANSWERS`
  to use the agent's answers of an earlier run again), `eval/wording.ts` has the 64.

## Files
`guard.ts` the one path to a signature. `rules.ts` decoder and fixed rules. `strict.ts`, `names.ts` and `sums.ts` further reasons to refuse, asked after them. `judge.ts` the second model. `state.ts` config
and ledger. `server.ts` the local process. `cli.ts` the commands. `eval/` how the second model was measured.
