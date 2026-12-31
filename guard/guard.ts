/**
 * The guard: one queue, one path to a signature. A draft is read by fixed code, checked by fixed rules, shown to the
 * judge, written to the ledger, and only then signed. Any error on the way is a refusal.
 */
import { randomBytes } from 'node:crypto';
import { checksum, concat, equal, formatUnits, fromHex, leftPad32, parseUnits, toBig, toHex, type Bytes } from '../src/bytes.ts';
import { readAccount } from '../src/account.ts';
import { draftHash, draftTx, signDraft, type Draft } from '../src/draft.ts';
import type { LeanSphincs } from '../src/leansphincs.ts';
import { Rpc } from '../src/rpc.ts';
import { SIGNATURE_BUDGET, type Key } from '../src/wallet.ts';
import type { Judge, Question } from './judge.ts';
import { pairingCode } from '../box/box.ts';
import * as R from './rules.ts';
import { covers } from './strict.ts';
import type { Config, Instruction, Ledger, Signed, Wait } from './state.ts';
import type { Vault } from './vault.ts';

type Proof = Draft['proofs'][number];
/** `proofs` has more than one entry only when the guard's own key is replaced: the old and the new key sign. */
export type Answer = { decision: 'sign' | 'refuse'; reason: string; proof?: Proof; proofs?: Proof[]; waitUntil?: string };
const BALANCE_OF = Uint8Array.of(0x70, 0xa0, 0x82, 0x31);
const TWO_DAYS = 2 * 86_400;
export const PLACES = ['phone', 'agent', 'paper'];

/** The same words, however they are spaced, in capitals or not, with or without a full stop. */
const sameWords = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '').replace(/[\p{P}~]+$/u, '');

export class Guard {
  c: Config;
  ledger: Ledger;
  rpc: Rpc;
  #keys: Key[];
  #lean: LeanSphincs;
  #judge: Judge | null;
  #vault: Vault | null;
  #notify: (text: string) => void;
  /** The pocket waits for a model, the main account must not wait behind it. They share no instruction and no wait. */
  #queues = { main: Promise.resolve() as Promise<unknown>, pocket: Promise.resolve() as Promise<unknown> };
  #waiting = 0;
  #mined = new Set<string>();
  now = () => Math.floor(Date.now() / 1000);
  /** Asked again before every signature. The signer looks at the disk for it, see `start`. */
  isFrozen = () => this.c.frozen;
  markFrozen = () => { this.c.frozen = true; };

  constructor(c: Config, ledger: Ledger, keys: Key[], lean: LeanSphincs, judge: Judge | null, vault: Vault | null, notify: (text: string) => void) {
    this.c = c;
    this.ledger = ledger;
    this.rpc = new Rpc(c.rpc);
    this.#keys = keys;
    this.#lean = lean;
    this.#judge = judge;
    this.#vault = vault;
    this.#notify = notify;
  }

  /** One draft at a time: two payments decided side by side could both use the same instruction. */
  draft(draft: unknown, note: string, owner: boolean): Promise<Answer> {
    // Bounded before anything is parsed: the largest honest draft has under 60,000 digits.
    let sender: 'main' | 'pocket';
    try {
      if ((draft as Draft).transaction.length > 80_000) throw new Error();
      sender = toHex(draftTx(draft as Draft, this.c.net).sender) === this.c.main ? 'main' : 'pocket';
    } catch (e) {
      return Promise.resolve({ decision: 'refuse', reason: e instanceof R.Refused || (e instanceof Error && !(e instanceof TypeError) && e.message) ? (e as Error).message : 'this is not a draft' });
    }
    if (this.#waiting >= 16) return Promise.resolve({ decision: 'refuse', reason: 'too many requests at once' });
    this.#waiting++;
    const run = this.#queues[sender].then(async (): Promise<Answer> => {
      let hash: string | null = null;
      try {
        hash = toHex(draftHash(draft as Draft, this.c.net));
        return await this.#decide(draft as Draft, hash, note, owner);
      } catch (e) {
        const reason = e instanceof Error ? e.message : 'unknown error';
        this.ledger.add({ is: 'refused', at: this.now(), hash, reason, note: note.slice(0, 500) });
        return { decision: 'refuse', reason, ...(e instanceof Waiting ? { waitUntil: e.until } : {}) };
      }
    });
    this.#queues[sender] = run.catch(() => {}).then(() => { this.#waiting--; });
    return run;
  }

  idle = () => Promise.all(Object.values(this.#queues));

  async #decide(draft: Draft, hash: string, note: string, owner: boolean): Promise<Answer> {
    const tx = draftTx(draft, this.c.net);
    const f = R.read(tx, this.c, this.#vault, this.now());
    const open = this.ledger.open(this.now(), f.sender, String(f.nonce));
    const isMine = (x: Bytes) => this.#keys.some((k) => equal(k.publicKey, x));
    // The owner puts me in the agent's place with the two other keys. Mine has no say yet, it only proves that it works.
    const added = f.slot === 1 && f.newKey !== null && isMine(f.newKey) && !f.signers.some(isMine);
    if (!added && !f.signers.some(isMine)) throw new R.Refused('none of my keys is asked to sign this');
    if (f.signers.length > 1 && f.signers.filter(isMine).length > 1) throw new R.Refused('two of the keys would be mine: the owner has to be one of the two');
    if (f.account === 'main' && !f.join && f.newKey && isMine(f.newKey) && f.slot !== 1) throw new R.Refused('I may hold one of the three keys, not two');
    this.#checkFrozen(f);
    if (f.payment) R.checkPayment(f, this.c, this.ledger, open);
    // The waiting time and the expiry hang on this machine's clock.
    if (Math.abs((await this.rpc.head()).time - this.now()) > 120) throw new R.Refused('the clock of this machine and the network differ by more than two minutes');
    let instruction: Instruction | null = null;
    let wait: string | null = null;
    let reason: string;
    if (f.account === 'pocket') {
      const a = await readAccount(this.rpc, this.c.net, tx.sender);
      R.checkPocket(f, a);
      if (f.newKey) {
        if (!owner) throw new R.Refused('only the owner can ask for a key change');
        if (!this.#keys.some((k) => equal(k.publicKey, f.newKey!))) throw new R.Refused('the new key is not one I prepared');
        const inMain = this.c.main ? (await this.#vault!.read(this.rpc, this.c.net, fromHex(this.c.main))).keys : [];
        if (inMain.some((k) => equal(k, f.newKey!))) throw new R.Refused('this key belongs to the main account: the two accounts must not share one');
        reason = 'the owner asked for a key change';
      } else [instruction, reason] = await this.#ask(f, open);
    } else if (f.join) {
      if (this.c.joined) throw new R.Refused('this account has its three keys already');
      const a = await readAccount(this.rpc, this.c.net, tx.sender);
      if (a.kind !== 'pq' || !a.key || !equal(a.key, f.join.current)) throw new R.Refused('the account does not have the key this names');
      if (a.nonce !== f.nonce) throw new R.Refused(`the account is at nonce ${a.nonce}, this draft uses ${f.nonce}`);
      // My key must become the agent's key, and nothing else. A new account has no savings to protect yet: no wait.
      if (!equal(f.join.agent, this.#keys[0].publicKey)) throw new R.Refused('the key in the place of the agent is not the one I was paired with');
      if (!this.#othersSigned(draft, hash, f.signers)) throw new R.Refused('the other keys have to sign first');
      reason = 'the account gets its three keys, one of them mine';
    } else {
      const v = await this.#vault!.read(this.rpc, this.c.net, tx.sender);
      this.#vault!.check(tx, this.c.net, v, this.now());
      const complete = this.#othersSigned(draft, hash, [...f.signers, ...(f.newKey ? [f.newKey] : [])]);
      // A payment may start here: my half moves nothing until the owner's half is there. A key change never starts here.
      if (!complete && f.newKey) throw new R.Refused('the other keys have to sign first');
      if (added) return this.#sign(draft, f, hash, null, null, 'the owner makes me the agent of this account');
      const token = f.payment?.token;
      const tokens = token ? toBig(await this.rpc.view(fromHex(token), concat(BALANCE_OF, leftPad32(tx.sender)), await this.rpc.height())) : 0n;
      wait = this.#waited(f, R.whyWait(f, this.c, this.ledger, f.payment !== null && (await this.#known(f)), v.balance, tokens, this.now()));
      // A thief with one key can put a new key of their own into the draft, and it proves itself. Only the owner knows the right one.
      if (f.newKey && !this.#confirmed(f)) throw new R.Refused(`the owner has not confirmed this new key: ${this.#confirm(f)}`);
      reason = complete ? 'within the fixed rules' : 'within the fixed rules; now the owner has to sign';
    }
    return this.#sign(draft, f, hash, instruction, wait, reason);
  }

  #checkFrozen(f: R.Facts): void {
    if (this.isFrozen() && !(f.account === 'main' && f.newKey && f.slot === 0)) throw new R.Refused('everything is frozen because the phone is lost. Only a new phone key is signed. When the new phone is in, the owner can end this: unfreeze');
  }

  /**
   * Stops every payment. It does not wait for the queue: what is in there is refused before its signature. Cancels also
   * what `status` does not show any more, such as a wait that was signed for once and could be used again.
   */
  freeze() {
    this.markFrozen();
    const now = this.now(), { instructions, waits, newKeys, signed } = this.ledger;
    let problem: string | undefined;
    try {
      for (const { id } of [...instructions, ...waits, ...newKeys]) this.cancel(id);
    } catch (e) {
      problem = `not everything that waits could be cancelled: ${(e as Error).message}`;
    }
    // A draft lives eleven minutes at most. What was signed before cannot be taken back.
    const late = this.#listed(signed.filter((s) => s.at > now - 660 && s.to));
    return { frozen: this.isFrozen(), ...(late.length ? { signedBefore: late } : {}), ...(problem ? { problem } : {}) };
  }

  #listed = (signed: Signed[]) => [...new Set(signed.map((s) => (s.to ? `${this.#units(s.asset, BigInt(s.amount))} ${s.asset} to ${checksum(fromHex(s.to))}` : 'a key change')))];

  #sign(draft: Draft, f: R.Facts, hash: string, instruction: Instruction | null, wait: string | null, reason: string): Answer {
    // The judge may have taken a while. Nothing is signed that has expired since.
    R.read(draftTx(draft, this.c.net), this.c, this.#vault, this.now());
    // From here to the end nothing else runs in between.
    this.#checkFrozen(f);
    // The owner may have cancelled the words or the wait since they were looked at.
    const stands = (!instruction || this.ledger.open(this.now(), f.sender, String(f.nonce)).some((x) => x.id === instruction.id)) && (!wait || this.ledger.waits.some((x) => x.id === wait));
    if (!stands) throw new R.Refused('this was cancelled, or its time is over: nothing was signed');
    let signed = draft;
    // Usually one key. Two when this guard's own key is being replaced: the old one and the new one.
    const mine = this.#keys.filter((k) => [...f.signers, ...(f.newKey ? [f.newKey] : [])].some((s) => equal(s, k.publicKey)));
    for (const k of mine) this.#count(k, f, hash, instruction, wait);
    for (const k of mine) signed = signDraft(signed, k, (t) => void R.read(t, this.c, this.#vault, this.now()), this.c.net, this.#lean);
    const proofs = signed.proofs.filter((p) => mine.some((k) => toHex(k.publicKey) === p.publicKey));
    return { decision: 'sign', reason, proof: proofs[0], proofs };
  }

  /** True if every other key has signed, false if one is missing. A wrong signature stops everything. */
  #othersSigned(draft: Draft, hash: string, signers: Bytes[]): boolean {
    const others = signers.filter((s) => !this.#keys.some((k) => equal(k.publicKey, s)));
    const signed = others.filter((s) => {
      const p = draft.proofs.find((x) => x.publicKey.toLowerCase() === toHex(s));
      if (p && !this.#lean.verify(s, fromHex(hash), fromHex(p.signature))) throw new R.Refused('the signature of the other key is wrong');
      return p !== undefined;
    });
    return signed.length === others.length;
  }

  /** The ledger knows what was signed. Whether it was paid, only the chain knows: a half that nobody completed is no payment. */
  async #paid(s: Signed): Promise<boolean> {
    if (!this.#mined.has(s.hash) && (await this.rpc.receipt(s.hash.slice(0, 66)).catch(() => null))?.ok) this.#mined.add(s.hash);
    return this.#mined.has(s.hash);
  }

  /** In the address book, my own pocket, or really paid from this account more than a day ago. */
  async #known(f: R.Facts): Promise<boolean> {
    const { to } = f.payment!, now = this.now();
    if (to === this.c.pocket || R.nameOf(this.c, to, now) !== null) return true;
    for (const s of this.ledger.signed.filter((x) => x.account === f.sender && x.to === to && x.at < now - 86_400).slice(-20)) if (await this.#paid(s)) return true;
    return false;
  }

  #confirm = (f: R.Facts) => `confirm-key ${PLACES[f.slot!]} <code>. The owner has to read the 12 characters from the new device: ask for them, do not suggest any`;
  #confirmed = (f: R.Facts) => this.ledger.newKeys.some((k) => k.account === f.sender && k.slot === f.slot && k.code === pairingCode(f.newKey!) && k.at > this.now() - 2 * TWO_DAYS);

  confirmKey(place: string, code: string): { id: string; confirmed: string } {
    const slot = PLACES.indexOf(place);
    if (slot < 0 || !this.c.main) throw new R.Refused('the place is phone, agent or paper');
    if (!/^[a-km-np-z2-9]{4}(-[a-km-np-z2-9]{4}){2}$/.test(code)) throw new R.Refused('the code has twelve characters, like abcd-efgh-ijkm');
    const id = randomBytes(4).toString('hex');
    this.ledger.add({ is: 'newkey', id, account: this.c.main, slot, code, at: this.now() });
    this.#notify(`Main account: the new ${place} key ${code} was confirmed. If that was not you: cancel ${id}`);
    return { id, confirmed: `${place} ${code}` };
  }

  #waited(f: R.Facts, what: string | null): string | null {
    if (!what) return null;
    const now = this.now();
    // A signature that nobody finished does not use the wait up, as long as its number is still the next one.
    const used = new Set(this.ledger.signed.filter((s) => s.nonce !== String(f.nonce)).map((s) => s.wait));
    const live = this.ledger.waits.filter((x) => x.account === f.sender && x.until + TWO_DAYS > now && !used.has(x.id));
    const w = live.find((x) => x.what === what);
    if (w && w.until <= now) return w.id;
    const until = w?.until ?? now + this.c.waitSeconds;
    if (!w) {
      if (live.length >= 20) throw new R.Refused('twenty requests are waiting already: the owner has to look at them (status, cancel)');
      const id = randomBytes(4).toString('hex');
      this.ledger.add({ is: 'wait', id, account: f.sender, what, at: now, until });
      this.#notify(`Main account: someone asked to ${what}. The key that signs next can finish it after ${new Date(until * 1000).toISOString()}. To stop it: cancel ${id}${f.newKey ? `. To allow it: ${this.#confirm(f)}` : ''}`);
    }
    // Both conditions at once, so that the owner can settle the code on the first day.
    throw new Waiting(f.newKey && !this.#confirmed(f) ? `${what}. Besides the waiting time it needs ${this.#confirm(f)}` : what, until);
  }

  async #ask(f: R.Facts, open: Instruction[]): Promise<[Instruction, string]> {
    if (!open.length) throw new R.Refused('there is no open instruction from the owner');
    const p = f.payment!;
    // Only my key moves this account's number. If it moved past a payment whose end nobody saw, that payment may have been made.
    const twin = this.ledger.signed.find((x) => x.account === f.sender && x.instruction && this.ledger.cancelled.has(x.instruction) && x.to === p.to && x.asset === p.asset && x.amount === String(p.amount) && BigInt(x.nonce) < f.nonce && x.at > this.now() - TWO_DAYS);
    if (twin && !open.some((i) => i.again)) throw new R.Refused('an earlier payment like this ended as expired or unclear, and it may have gone through after all. Look at both accounts on the explorer. If it did not arrive, use --again');
    const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');
    const before: Signed[] = [];
    for (const s of this.ledger.signed.filter((x) => x.to === p.to).slice(-10)) if (await this.#paid(s)) before.push(s);
    const limit = (amount: string, asset: string) => parseUnits(amount, this.#decimals(asset));
    const odd = open.map((i) => covers(i, f, this.c, before.length > 0, this.now(), limit)), fit = open.filter((_, n) => odd[n] === null);
    if (!fit.length) throw new R.Refused(odd.at(-1)!);
    // Money that goes home cannot be stolen that way, so no model is asked about it.
    if (!this.#judge || R.goesHome(f, this.c)) {
      const why = fit.map((i) => R.plain(i, f, this.c, this.now(), limit)), n = why.indexOf(null);
      if (n < 0) throw new R.Refused(why.at(-1)!);
      return [fit[n], "one sum and one recipient, as in the owner's words"];
    }
    const made = (i: Instruction) => this.ledger.madeFor(i, f.sender, String(f.nonce));
    const q: Question = {
      payment: {
        amount: p.text, to: checksum(fromHex(p.to)),
        recipient_name_in_address_book: R.nameOf(this.c, p.to, this.now()),
        address_is_written_in_instructions: fit.filter((i) => R.addressesIn(i.text).includes(p.to)).map((i) => i.id),
        most_it_can_cost_in_fees: `${formatUnits(f.maxFee)} ETH`,
      },
      instructions: fit.map((i) => ({ id: i.id, given: day(i.at), text: i.text,
        total_with_this_payment: `${this.#units(p.asset, made(i).reduce((n, s) => n + (s.asset === p.asset ? BigInt(s.amount) : 0n), p.amount))} ${p.asset}`,
        payments_already_made: made(i).map((s) => ({ when: day(s.at), amount: `${this.#units(s.asset, BigInt(s.amount))} ${s.asset}`, to: checksum(fromHex(s.to)) })) })),
      earlier_payments_to_this_address: before.map((s) => ({ when: day(s.at), amount: `${this.#units(s.asset, BigInt(s.amount))} ${s.asset}` })),
    };
    const v = await this.#judge(q);
    if (!v.approve) throw new R.Refused(v.reason);
    // Asked again: the owner may have cancelled it while the judge was thinking, or its time is over.
    const i = this.ledger.open(this.now(), f.sender, String(f.nonce)).find((x) => x.id === v.instruction && fit.includes(x)) ?? (() => { throw new R.Refused('this instruction is not open any more'); })();
    return [i, v.reason];
  }
  #decimals = (asset: string) => (asset === 'ETH' ? 18 : this.c.tokens.find((t) => t.symbol === asset)?.decimals ?? 0);
  #units = (asset: string, n: bigint) => formatUnits(n, this.#decimals(asset));

  /** Written to disk before the key is used. A crash can only make the count too high. */
  #count(k: Key, f: R.Facts, hash: string, i: Instruction | null, wait: string | null): void {
    const key = toHex(k.publicKey);
    const used = Math.max(this.signatures(key), Number(f.nonce)) + 1;
    if (used > SIGNATURE_BUDGET && !f.newKey) throw new R.Refused('this key has signed as often as it safely can: change the key');
    this.ledger.add({
      is: 'signed', at: this.now(), hash, key, account: f.sender, nonce: String(f.nonce), asset: f.payment?.asset ?? '', to: f.payment?.to ?? '',
      amount: String(f.payment?.amount ?? 0), fee: String(f.maxFee), instruction: i?.id ?? null, wait,
    });
  }
  signatures = (key: string) => this.ledger.signed.filter((s) => s.key === key).length;

  instruct(text: string, o: { uses?: number; days?: number; max?: { amount: string; asset: string } | null; again?: boolean } = {}): Instruction {
    const uses = o.uses ?? 1, days = o.days ?? 7;
    if (!text.trim() || text.length > 4000) throw new R.Refused('an instruction has 1 to 4000 characters');
    if (!Number.isInteger(uses) || uses < 1 || uses > 1000 || !(days > 0 && days <= 366)) throw new R.Refused('bad number of payments or days');
    if (o.max && o.max.asset !== 'ETH' && !this.c.tokens.some((t) => t.symbol === o.max!.asset)) throw new R.Refused('unknown currency in the limit');
    if (o.max) parseUnits(o.max.amount, this.#decimals(o.max.asset));
    R.checkText(text); // a mistyped address is reported now, not when the payment fails
    const at = this.now();
    // `pay` cancels its words when nothing was signed for them. So words that are open belong to a payment that still runs or was cut off.
    const same = o.again === false ? this.ledger.instructions.filter((x) => sameWords(x.text) === sameWords(text) && x.at > at - 600) : [];
    if (same.some((x) => this.ledger.used(x, '', '') > 0)) throw new R.Refused('this was paid with the same words a few minutes ago. If the owner really wants it twice, add --again');
    const open = same.find((x) => x.uses === 1);
    if (open) throw new R.Refused(`a payment with the same words is still running, or was cut off. Nothing new was paid. To end it: cancel ${open.id}. Then look at the account, and pay again only if it was not paid`);
    const i: Instruction = { id: randomBytes(4).toString('hex'), text, at, until: at + Math.floor(days * 86_400), uses, max: o.max ?? null, ...(o.again ? { again: true } : {}) };
    this.ledger.add({ is: 'instruction', ...i });
    return i;
  }

  /** For the owner: cancels, and says what it could not stop any more. `cancelled` is true only if something was left to stop. */
  revoke(id: string) {
    const { instructions, signed } = this.ledger, i = instructions.find((x) => x.id === id);
    const mine = signed.filter((s) => s.instruction === id || s.wait === id), left = i ? this.ledger.used(i, '', '') < i.uses : !mine.length;
    const found = this.cancel(id), late = this.#listed(left ? mine.filter((s) => s.at > this.now() - 660) : mine);
    return { cancelled: found && left, ...(late.length ? { signedBefore: late, next: `already signed, may still be paid or is paid already: what is in "signedBefore" cannot be stopped any more. Look at the account.${found && left ? ' Nothing more is signed for these words.' : ''}` } : {}) };
  }

  cancel(id: string): boolean {
    const found = [...this.ledger.instructions, ...this.ledger.waits, ...this.ledger.newKeys].some((x) => x.id === id);
    if (found) this.ledger.add({ is: 'cancel', at: this.now(), id });
    return found;
  }

  paperChecked(): void {
    this.ledger.add({ is: 'paper', at: this.now() });
  }

  /** What needs a person's attention. Reads the chain and signs nothing. */
  async check(): Promise<string[]> {
    const out: string[] = [];
    for (const p of this.c.people) {
      const why = R.confusing(p.name, this.c);
      if (why) out.push(`the name "${p.name}" in the address book is not used: ${why}. Take it out: forget "${p.name}"`);
    }
    const mine = (k: Bytes) => this.#keys.some((x) => equal(x.publicKey, k));
    const look = async (what: string, f: () => Promise<void>) => {
      try {
        await f();
      } catch (e) {
        out.push(`${what}: ${e instanceof Error ? e.message : 'unknown error'}`);
      }
    };
    if (this.c.pocket) await look('pocket', async () => {
      const a = await readAccount(this.rpc, this.c.net, fromHex(this.c.pocket!));
      if (!a.key || !mine(a.key)) out.push('pocket: my key does not control it');
      else if (Math.max(this.signatures(toHex(a.key)), Number(a.nonce)) > SIGNATURE_BUDGET * 0.9) out.push('pocket: the key has signed often, change it');
    });
    if (this.c.main && this.c.joined) {
      await look('main account', async () => {
        const v = await this.#vault!.read(this.rpc, this.c.net, fromHex(this.c.main!));
        if (!v.keys.some(mine)) out.push('main account: none of my keys belongs to it');
      });
      if ((this.ledger.paper ?? 0) < this.now() - 90 * 86_400) out.push(`paper: ${this.ledger.paper ? 'not checked for 90 days' : 'never checked'}. Ask the owner to check all 24 words from the paper in the wallet page's Settings, never to send them to you. If the page says that they are right: paper-checked`);
    }
    // If the owner did not ask for one of these, this is where they hear of it.
    for (const w of await this.#open()) out.push(`${w.signed ? 'signed once but not finished, and it can be signed again without another wait. The waiting time was over at' : w.until > this.now() ? 'waiting until' : 'can be finished now, the waiting time was over at'} ${new Date(w.until * 1000).toISOString()}: ${w.what}. If the owner did not ask for this: cancel ${w.id}`);
    return out;
  }
  /** What waits, as `#waited` sees it: a wait is used up when the number of its signature is, not when I have signed. */
  async #open(): Promise<(Wait & { signed?: true })[]> {
    // Only those of the wallet I am in now: after `setup --other-wallet` there may be none, and old waits are not its own.
    const live = this.ledger.waits.filter((w) => w.account === this.c.main && w.until + TWO_DAYS > this.now()), halves = (w: Wait) => this.ledger.signed.filter((s) => s.wait === w.id);
    if (!live.some((w) => halves(w).length)) return live;
    const next = await this.#vault!.read(this.rpc, this.c.net, fromHex(this.c.main!)).then((v) => v.nonce, () => 0n); // unknown: show it
    return live.flatMap((w) => (!halves(w).length ? [w] : halves(w).every((s) => BigInt(s.nonce) >= next) ? [{ ...w, signed: true as const }] : []));
  }

  async status() {
    const now = this.now();
    // Whose wallet used the link only the owner can say. Until then nothing here names it, so that nobody confirms it from here.
    const shown = (x: { account: string }) => this.c.confirmed || x.account !== this.c.main;
    return {
      network: this.c.net.id, rpc: this.c.rpc, main: this.c.main && this.c.confirmed ? checksum(fromHex(this.c.main)) : null, pocket: this.c.pocket && checksum(fromHex(this.c.pocket)),
      joined: this.c.joined, confirmed: this.c.confirmed, frozen: this.isFrozen(), people: this.c.people, tokens: this.c.tokens.map(({ address, symbol, decimals }) => ({ address, symbol, decimals })),
      paperChecked: this.ledger.paper,
      agentCode: this.#keys.length ? pairingCode(this.#keys[0].publicKey) : null,
      keys: this.#keys.map((k) => ({ code: pairingCode(k.publicKey), publicKey: toHex(k.publicKey), signatures: this.signatures(toHex(k.publicKey)), of: SIGNATURE_BUDGET })),
      instructions: this.ledger.open(now, '', '').map((i) => ({ ...i, used: this.ledger.used(i, '', '') })),
      waiting: (await this.#open()).filter(shown),
      confirmedKeys: this.ledger.newKeys.filter((k) => shown(k) && k.at > now - 2 * TWO_DAYS),
      lastPayments: this.ledger.signed.filter(shown).slice(-10),
    };
  }
}

class Waiting extends Error {
  until: string;
  constructor(what: string, until: number) {
    super(`a waiting time runs for this: ${what}. It is over at ${new Date(until * 1000).toISOString()}. Then the same has to be started again, on the phone or here: a link lives only ten minutes`);
    this.until = new Date(until * 1000).toISOString();
  }
}
