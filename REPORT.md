**This is an audit by AI agents, not by a firm.** No outside company has examined this wallet. Please do not call it "audited".

# Security review of the pqacc wallet, 30 December 2026, updated 31 December 2026

The wallet runs on a public test network (hegota-devnet-1) with test money that has no value. This review is no reason to use it for real money.

- Reviewed: the contract, the web pages, the agent's signer, the drop box, the welcome service and the relay.
- Released version: the files listed in `HASHES.txt`, with the signer `pq-guard.mjs` whose SHA-256 begins with `701d49b2a1968baf`. The full review was done on an earlier version of 30 December. After it, every change up to the released version was compared, and the fixes were checked.

## A few words first

A wallet starts with one key: 24 words on paper. If you connect an AI agent, it has three keys: phone, agent and paper. Any two of them can pay from the savings. The agent can also have a small account of its own, the spending money.

- The **signer** is the program that holds the agent's key. A **freeze** tells it to stop paying, until somebody runs `unfreeze` on that computer. Your agent can do that.
- A **passkey** is a key that your phone opens with your face, finger or PIN. A **node** is a computer of the test network that answers the wallet's questions.
- Words like `pay`, `stop`, `cancel`, `status` or `unfreeze` are commands that your agent types for you. `--again` is an addition to `pay` that says: really pay a second time.
- The **drop box** passes messages between phone and agent. The **relay** connects the page to the network. The **welcome service** creates new accounts and gives them test money.

## Result

No critical problem was found. Six problems of high severity were found, and all six were fixed before the release. Each fix was checked by an agent that had not written it: for the four program faults by running the original attack again, for the two false texts by comparing them with the code.

For the website risk among them only the text could be corrected: whoever controls the website can still take wallets.

Some smaller problems are still open. They are listed below.

## How it was done

1. Six AI agents each took one area and did not see each other's results: contract; keys and signatures; web pages; the agent's signer; services; and mistakes and tricks that hit people.
2. All attacks ran on our own copies, on private local test chains, with the agents' own keys. Two agents also fetched our public pages to look at them. By mistake, one test was set to ask our live drop box for about a minute, about 15 requests that change nothing. It was stopped. We did not check whether the requests arrived.
3. A problem normally counted only if a program could show it, or, for a wrong text, if the code contradicted it. A few smaller ones were found by reading the code. All high findings, and the program faults chosen for this release, were reproduced a second time.
4. Fixes were checked by agents that had not written them. One exception: the new instructions for replacing a wallet were written and tested by the same agent.
5. The contract's 231 bytes were also examined with a mathematical proof in Lean, written with AI. It shows, under stated assumptions, that moving money or changing keys needs two different keys of the three.
6. A larger group of smaller AI models searched for further faults, mostly in the everyday use of the signer. Many of its tasks ended without a result. For most of those about payments, the agent leading that search wrote tests of its own. It gave no result on the transaction format, the contract, the step from one key to three or the lost phone; other agents looked at these.

The agents that wrote the wallet and those that reviewed it are AI models too, mostly from the same family. They may share blind spots.

## High findings, all fixed

| Problem | What could happen | Now |
|---|---|---|
| Browser translation of the 24 words | The words could go to the translation service, and the owner could write down translated words that open nothing | The pages ask the browser not to translate. In a test with a stand-in translator no word was sent. A translator that ignores the request cannot be stopped |
| "Frozen" was not always frozen | After a freeze during a start, the signer could go on paying although it had said "frozen" | Every freeze is seen before the next signature. A later freeze also wins over an earlier unfreeze |
| Set-up link opened on the agent's own computer | Two of the three keys lay in readable files on one computer | The page stops where no passkey can protect the key, and says what can be lost. An owner can still choose to go on |
| Paper not fully checked | A wrong word on paper, and later a lost phone, could lock the savings for good, while the wallet said the paper was checked | All 24 words must be typed correctly before the agent is connected |
| A false promise about the website | The text denied that a changed website could take a wallet with one key | The text now says it plainly. This risk remains, as with every wallet that runs in a web page |
| Removal steps | They did not say that one of the three savings keys is deleted | The steps now say it |

## Other problems that were fixed

- More ways in which a freeze did not stop a payment, or an old signer went on running after an update. One rare case is only covered by a warning, see "Still open".
- A signed request that no longer appeared in the list of waiting requests.
- A damaged record file that made every command hang.
- Sums such as "0. 5 ETH" that were read as 5 ETH.
- The same payment made twice when a command was run twice at once.
- A note inside a payment link that could pose as the wallet's own text. Notes were removed.
- The welcome service could stay overloaded after a failure, and a few visitors could block its queue.
- Waiting agents used too many requests of the hosting plan.
- The signer stopped at every start if the agent had let go of a wallet while a signed savings request was still waiting.
- A contact's name was found inside a longer name: with only 王 in the address book, words for 王小明 allowed a payment to 王; the same with Ann and "Ann-Marie". Such words are now refused in all but a few spellings. Descriptions such as "the brother of Bob" are not caught, see "Still open".
- Sums that have to be calculated or that are only a limit, such as "half of 5 ETH", "5 to 6 ETH" or "at most 5 ETH", were read as the number next to the coin. Most such wordings are now refused.
- `cancel` could answer "cancelled" while the payment was still signed a moment later. It is now looked at again right before the signature, and the answer says if something was signed already.
- After the answer "unclear", the same payment could be made a second time with the same words. It now needs `--again`.
- Instructions for replacing a wallet did not say that the money has to be moved.
- Several texts that promised more than the program does.

## Still open

None of these is known to let a stranger take the savings.

**Medium**
- If an old account once allowed an app to spend its tokens, the app still can after the upgrade, and this wallet cannot take that back. Remove such permissions before the upgrade.
- If you save the page to disk and use it from there, any other web file you open from the disk can read the phone's key or change the address shown for receiving money. Use the website or your own server.
- If our website disappears, the phone's key is lost with it. The money can then be reached only with technical knowledge.
- If the signer was set up with the special setting `GUARD_SOCKET` and is updated without it, the old program goes on running and can pay, although `stop` and `freeze` report success. Use the same setting for every command.
- Someone who sends very many requests may be able to make the relay, the drop box and the welcome service unavailable until the next day. No money is lost.
- "Remove the wallet from this phone" leaves the phone's key for a connected wallet in the browser. The next user of that browser may then hold one of your three keys.
- **Replacing a lost phone can get stuck.** If the page is closed after the new phone has signed and before the agent has answered, the page later says "Your last transaction is still under way: wait up to 1 min", however long you wait. No money is lost, and the new phone's key is kept. The way out, walked three times in a test: at least 11 minutes after signing, open `https://pqacc.org/agent` in the same browser, typed by hand and not through a link, and tap your account under "Accounts on this phone". When the page says "It was never mined and now it never can be", tap "Back to the account", type the 24 words again and sign once more. Do not delete the browser's data, or the waiting time starts again. A fix is planned for the next version of the page.
- **A freeze stops the signer, but your agent can lift it with one command.** In a live test the owner said "freeze everything" and later only asked for a payment. Two of three AI agents then ran `unfreeze` by themselves and paid. Sum and recipient were as asked. This matters most when your phone is stolen, because a thief may write to your agent from it.
  - In an earlier test the owner said only "unfreeze", and two of four agents then paid a request that had been refused during the freeze. A false message of the signer helped: it can say that an earlier equal payment is unclear although it arrived.
  - On 31 December the instructions for agents were made clearer, and tested on the test network with two agent programs that use the same AI model, 20 runs for each text. With the text before, the agent lifted the freeze by itself in 2 of 20 runs, and in 5 of the other 18 it paid after a bare "unfreeze" without asking. With the new text neither happened in 20 runs. That makes it rarer, not impossible: 20 runs cannot rule out a rate of up to about 14 percent, and other AI models were not tested with it. An instruction is no lock.
  - What to do: while everything is frozen, ask your agent for no payment. To be sure, end the agent program itself or switch its computer off. `stop` alone does not help, since the next command starts the signer again; the freeze stays, but the agent can still lift it.
  - If the phone is not lost and you only want to be careful, let the agent send the spending money back to your wallet first ("pay it to my wallet") and freeze after that. Once frozen, this payment is refused too.
  - The savings still need a second key, from your phone or your paper. A thief who can also use the key on your stolen phone has that second key.
  - Planned for the next version of the signer: only a signature from your phone or your paper ends a freeze. It will still not stop an agent that changes files on its computer, nor a thief who can use the key on your phone and reaches the chat with your agent.
- If you change the limits by hand in the signer's settings file, they count only after a restart, and `status` does not say so.
- **The wrong person can still be paid.** Words that only mention a contact can count as naming that contact. With "send 1 ETH to the brother of Bob" or "to anyone but Bob", the signer allows a payment to Bob. The agent has to pick Bob as well. Write the full name or the address of the person you mean.
- If a node once reports a far too high block number, the signer refuses every payment with "header not found", even when the node is right again. No money is lost. The way out: the agent runs `stop`, then pays again.

**Low**
- The count of signatures per key can start again on a new device. The signature scheme has a limit of 130,687 per key; an ordinary owner stays far below it. After 100,000 transactions, the pages would no longer let an account pay, even with a new key.
- Repeating a request in other words, or after more than ten minutes, counts as a new payment.
- If a letter or a digit is attached to a contact's name ("Bobs", "Northwind2"), the signer does not recognise the contact. If a forged mail with another address is then part of your words, a payment to that address is allowed. Read what you pass on to your agent.
- The signer does not understand conditions. "Pay Bob 5 ETH, but only if ..." or "do not pay" can count as an instruction to pay. A second model as checker catches some of these, not all. In the authors' tests, without a second model, 4 of 218 bad payments passed when the agent was tricked, and 26 when it was hostile.
- A few unusual ways of writing a name or a sum still pass. In our tests 5 of 292 sentences with a name inside a longer name and 63 of 1,305 with an unclear sum did. Write full names and plain numbers.
- The stricter rules also refuse some harmless sentences: 5 of 98 English and 3 of 82 Chinese ones in our test. The authors measured up to about one in ten in Chinese, and in a harder test of theirs 34 of 120 good payments were refused.
- If a `pay` was cut off, the same words after eleven minutes pay a second time. Look at the account first.
- One payment can have two waits at the same time, for example one for a new address and one for a large sum. Cancelling one leaves the other, and when that one is over, the payment can still be signed. `status` shows both: cancel each of them, or use `freeze`.
- The daily share of a token is counted by the name the token has in the list. If you enter the same token again under another name, its share starts at zero.
- If the notice about a waiting payment cannot be delivered, it is not sent again at once but only with the daily check, at the latest when the 24 hours end. Look at `status` from time to time.
- If the clock of the agent's computer is up to two minutes ahead, the answer to a `freeze` can leave out a payment that was signed 11 to 12 minutes earlier and may still go through. Nothing new is signed.
- One unbroken row of several thousand digits in a request keeps the signer busy for up to half a minute.
- In a rare case, after a payment has expired, the signer fails to block the old request and does not say so. The same words can then pay again.
- Removing a contact also cancels payment orders that merely contain the same word. Orders that hold only the address stay open: cancel those yourself.
- A contact saved earlier under a name that is also a coin or an ordinary word, such as "Dai" or "To", is ignored. If your words also hold another address, that address can be paid. The command `health` lists such names.
- With the larger choice of spending money at the set-up, the agent's share of the savings for that day is used up. Even a small payment from the savings then waits 24 hours, unless phone and paper sign it. The page does not say so beforehand. With the smaller choice it worked at once.
- If network fees rise, the agent may refuse the larger choice of spending money right after the set-up. The page only says that the agent refused. Nothing is lost.
- If the signer runs under another user of the computer, the agent cannot stop it for an update; the owner has to do that.
- A small payment may carry a fee that is large compared with it.
- If the signer's files are lost, its history, and in some cases a freeze, are forgotten without a warning.
- A savings request in progress at the moment of a freeze is refused, but its 24-hour wait is not cancelled. After the freeze ends, the agent may sign it without a new wait. The phone or the paper must still sign too.
- A freeze does not remove a new name from the address book. If a thief added one, it counts as known after 24 hours. Check the address book before `unfreeze`.
- A freeze made while the computer's clock was ahead cannot be ended normally until the time has caught up.
- With a second AI model as checker, and in a rare combination of settings, that model can be shown too small a total.
- A faulty network node can show a long text of its own in the page, or stop the page until it is reloaded. Never follow such a text, above all if it asks for your 24 words.
- The choice of an own node is forgotten on the next page.
- In a rare case after a phone replaced a lost one, the encrypted paper key stays on that phone until the page is opened again. Until then that phone holds two of the three keys, the paper key in encrypted form. (Found by reading the code, not run.)
- The welcome service can still be kept busy by a few strangers when the test network answers slowly. After a crash at a bad moment it could give one gift twice.
- A few error messages give a wrong reason, for example "no test money" when the service is only busy.

## What you should know as an owner

- **Before you connect an agent, the 24 words alone control everything.** With three keys, any two control the savings, and losing two loses them. Keep the 24 words on paper and show them to nobody, not to your agent either.
- **Open the wallet on your phone,** not on the computer your agent runs on.
- **Whoever controls the website can take a wallet with one key** at its next payment. A wallet with three keys can also be taken if the owner types the 24 words or connects an agent on the changed page.
- **The agent can be tricked.** Keep as spending money only what you can lose. The daily share and the waiting time are settings on the agent's computer, not rules of the contract. A thief who can use your phone key and your chat with the agent may talk it into changing them, and then take everything at once.

## What held

- In the contract, no way was found to move the savings of a three-key wallet with one key, or for a stranger to lock an account or take it over during set-up.
- More than 21,000 altered transactions were tried. The wallet refused most of them. Among the 5,859 it accepted, no two different ones had the same description.
- In our tests no link, other website or lying network node could take a key or change what is signed. A lying node can still show a false balance, a false receipt or a false text.
- For the last change of the payment rules, the signer was compared with the version before it on about 1.8 million generated texts. No text was found that only the new one allows. A separate test did find one such case, a coin with the same name as a contact. It was fixed, and that test then passed.
- The released pages and the signer were rebuilt from the source, and right after the release the live website served exactly these files to a plain download program. The compiled signature module inside them was not rebuilt.
- For a short time after the release, the hosting company added one line with its own statistics script to the pages that a browser gets. The security rules of the pages did not allow it to run. Since the update of the pages on 31 December this line is gone, and a browser gets the same bytes as `HASHES.txt`.

## Not covered

- **Real devices:** real phones, Safari on an iPhone, passkey providers, screen readers, and a real browser translation service.
- **The signature scheme itself** and a rebuild of its compiled module. We only checked how the wallet uses it.
- **Other network software:** everything ran on one Ethereum client, ethrex.
- **The live hosting:** its settings, its limits, and how long deleted data can be restored there.
- **The signer** on macOS, during a power cut or with a full disk.
- **Most interruptions** in the middle of replacing a lost phone or changing a key. The normal course was run from start to finish. For a lost phone, only a few interruptions were run, among them the closed page described above; the others were only read in the code. The day of waiting was shortened in these tests.
- **Real AI agents** that read hostile text, and a real second model as checker.
- Look-alike websites, browser extensions and the software packages that the build uses.
- One automatic test of the signer failed once, and its output was lost. More than 30 repeated runs passed. The likely cause is a shared test account; that is not proven.
