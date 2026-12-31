# The welcome service

`POST {"publicKey":"0x…"}` creates the account that is born from this key (`src/birth.ts`) and gives it a little test ETH, in
one transaction. `"pocket": true` asks for the smaller amount for an agent's account. Test network only.

- 200 `{"address","hash"}`: sent, not yet in a block. 200 `{"address","already":true}`: the account exists.
- 400, 429, 503 `{"error"}`: one sentence for the user.

**What it can do to a user:** nothing but refuse. The address follows from the key, so a wallet computes it itself and then
reads the chain. The service holds one key of its own, with test ETH, and has no power over any account it creates. An
account can also be created without it: anybody can send `birthData` to the factory.

**What it pays** (hegota-devnet-1, 2026-12-30, tip 0.01 gwei, base fee almost zero): the step to three keys cost 0.000022 ETH,
ten payments with two keys 0.000068, ten payments with one key 0.000035. A main account gets 0.001 and a pocket 0.0005. That
is about ten times the cost, so there is something to send and room for higher fees.

**Limits:** 6 new accounts a day from one address (IPv6: one /64), 200 a day in all, and 5 requests a minute from one address, counted by the service itself (in memory: a restart begins again). Cloudflare's own limit in front of it is loose. An
account that has money already is only created: no gift, and no limit. Asking again for the
same key is free. It gives the same transaction, or a new one for the same nonce if no block took the first for three minutes. Our own testers have a second key and their own counts (`TEST_KEY`,
`TEST_PLACES`), so they do not use up the public ones. Someone with many addresses can use up a day's
accounts, which is most of what the service holds. Whoever knows a new key can ask for the pocket amount before its owner
asks for the larger one. There is one queue, with at most ten
requests in it and at most two of them from one network (one IPv4 address, or for IPv6 one /48); the next ones hear at once that they should try again in a
minute. Those whom the day's limits refuse do not enter it. A slow node can still hold it for up to half a minute per request, and somebody with
five networks or more, and many addresses in each, can keep it full. With a slow node four networks are enough to turn some people away.

**When it runs low:** the service itself warns nobody; we check from outside. Look at the balance of 0xa689d80d906Ba5B3327D3c34559ba9A9b9EFa4CC on the explorer, and refill it
below 0.08 ETH, which is about 50 set-ups, half of the most that one day allows. With an empty pot the page points to the network's own faucet.

**What it keeps:** for each account it created, the address and the hash, which are public on the chain; the day's counts, under
a keyed hash of the address the request came from, deleted at the first new account of another day. The addresses of the last minute's requests are in memory only. It writes no logs.
Cloudflare, which runs it, sees the requests.

    npx wrangler deploy -c welcome/wrangler.jsonc
    npx wrangler secret put FUNDER_KEY -c welcome/wrangler.jsonc
