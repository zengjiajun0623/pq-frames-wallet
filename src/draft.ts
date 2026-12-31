/**
 * A half-signed transaction, as plain JSON, for accounts that need more than one key. Everybody signs the same 40-byte
 * hash, in any order, on any device. The hash covers which keys must sign and how long each proof is, so the signers
 * are chosen when the draft is made; it does not cover the proofs. Only leanSPHINCS proofs. Not used by the page.
 */
import { concat, equal, fromHex, isZero, toHex, type Bytes } from './bytes.ts';
import * as F from './frametx.ts';
import { MESSAGE_BYTES, PUBLIC_KEY_BYTES, SIGNATURE_BYTES, type LeanSphincs } from './leansphincs.ts';
import type { Profile } from './network.ts';

/** `transaction` is the encoded transaction with zeros where the proofs go. All byte strings are 0x-hex. */
export type Draft = { network: string; transaction: string; proofs: { publicKey: string; signature: string }[] };

const CLAIM_BYTES = 2 + PUBLIC_KEY_BYTES + MESSAGE_BYTES;
const keyOf = (f: F.Frame) => f.data.slice(2, 2 + PUBLIC_KEY_BYTES);
const proofFrames = (tx: F.FrameTx) => tx.frames.filter((f) => f.mode === F.Mode.PROOF);

export function newDraft(tx: F.FrameTx, net: Profile): Draft {
  const draft = { network: net.id, transaction: toHex(F.encodeTx(tx)), proofs: [] };
  draftTx(draft, net);
  return draft;
}

/** The unsigned transaction of a draft from anywhere. Throws unless it is valid, on this network and still blank. */
export function draftTx(draft: Draft, net: Profile): F.FrameTx {
  const need = (ok: boolean, what: string) => {
    if (!ok) throw new Error(`bad draft: ${what}`);
  };
  // Exactly these fields: anything else could mean something to one signer and nothing to the next.
  const only = (x: unknown, ...names: string[]) =>
    need(typeof x === 'object' && x !== null && Object.keys(x).sort().join() === names.sort().join(), `expected exactly ${names.join(', ')}`);
  only(draft, 'network', 'transaction', 'proofs');
  need(draft.network === net.id, 'it is for another network');
  need(Array.isArray(draft.proofs), 'no list of proofs');
  for (const p of draft.proofs) {
    only(p, 'publicKey', 'signature');
    need(fromHex(p.publicKey).length === PUBLIC_KEY_BYTES && fromHex(p.signature).length === SIGNATURE_BYTES, 'a proof has the wrong length');
  }
  const raw = fromHex(draft.transaction);
  const tx = F.decodeTx(raw);
  need(equal(F.encodeTx(tx), raw), 'not in canonical form');
  F.checkStatic(tx, net);
  const frames = proofFrames(tx);
  need(frames.length > 0, 'nobody has to sign it');
  for (const f of frames) {
    need(f.target !== null && equal(f.target, net.leansphincsVerifier), 'it asks for a proof that is not leanSPHINCS');
    need(f.data[0] === PUBLIC_KEY_BYTES && f.data[1] === MESSAGE_BYTES && f.data.length === CLAIM_BYTES + SIGNATURE_BYTES, 'wrong claim');
    // A message of zeros stands for the signature hash. Any other message would not be about this transaction.
    need(isZero(f.data.subarray(2 + PUBLIC_KEY_BYTES)), 'a proof is not blank, or is about something else');
  }
  need(new Set(frames.map((f) => toHex(keyOf(f)))).size === frames.length, 'the same key is asked twice');
  return tx;
}

/** The keys that must sign, in order. */
export const draftKeys = (draft: Draft, net: Profile): Bytes[] => proofFrames(draftTx(draft, net)).map(keyOf);

/** The 40 bytes that every key signs. */
export const draftHash = (draft: Draft, net: Profile): Bytes => F.sigHash40(draftTx(draft, net));

/** Adds a signature made elsewhere, after verifying it. Returns a new draft; an existing proof of the key is replaced. */
export function addProof(draft: Draft, publicKey: Bytes, signature: Bytes, net: Profile, lean: LeanSphincs): Draft {
  if (!draftKeys(draft, net).some((k) => equal(k, publicKey))) throw new Error('this transaction does not ask for that key');
  if (!lean.verify(publicKey, draftHash(draft, net), signature)) throw new Error('the signature is not valid for this transaction');
  const id = toHex(publicKey);
  return { ...draft, proofs: [...draft.proofs.filter((p) => p.publicKey.toLowerCase() !== id), { publicKey: id, signature: toHex(signature) }] };
}

/**
 * Signs a draft. `read` must take the transaction apart completely and throw if it is not exactly one the signer
 * understands and wants; it is required, so that nothing is signed blindly. The caller counts
 * the signature first: a leanSPHINCS key may only sign a limited number of times.
 */
export function signDraft(draft: Draft, key: { seed: Bytes; publicKey: Bytes }, read: (tx: F.FrameTx) => void, net: Profile, lean: LeanSphincs): Draft {
  const tx = draftTx(draft, net);
  const hash = F.sigHash40(tx);
  if (!draftKeys(draft, net).some((k) => equal(k, key.publicKey))) throw new Error('this transaction does not ask for that key');
  // An async check would say no too late, so it is refused.
  if ((read(tx) as unknown) !== undefined) throw new Error('`read` must throw or return nothing');
  return addProof(draft, key.publicKey, lean.sign(key.seed, hash, key.publicKey), net, lean);
}

/** The complete transaction, ready to send. Throws unless every key has signed and every proof is valid. */
export function finish(draft: Draft, net: Profile, lean: LeanSphincs): F.FrameTx {
  const tx = draftTx(draft, net);
  const hash = F.sigHash40(tx);
  const frames = tx.frames.map((f) => {
    if (f.mode !== F.Mode.PROOF) return f;
    const key = keyOf(f);
    const proof = draft.proofs.find((p) => p.publicKey.toLowerCase() === toHex(key));
    if (!proof) throw new Error(`the key ${toHex(key).slice(0, 14)}… has not signed yet`);
    const signature = fromHex(proof.signature);
    if (!lean.verify(key, hash, signature)) throw new Error(`the signature of ${toHex(key).slice(0, 14)}… is not valid`);
    return { ...f, data: concat(f.data.slice(0, CLAIM_BYTES), signature) };
  });
  const signed = { ...tx, frames };
  if (!equal(F.sigHash40(signed), hash)) throw new Error('adding the proofs changed the transaction');
  return signed;
}
