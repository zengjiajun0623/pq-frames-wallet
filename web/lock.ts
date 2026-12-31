/**
 * Keeps one key on this phone, encrypted. The key to it comes out of a passkey (WebAuthn PRF) and only after Face ID, a
 * fingerprint or the screen lock, every time. Without PRF nothing is kept: there is no weaker fallback.
 */
import { concat, fromHex, toHex, type Bytes } from '../src/bytes.ts';
import { button, errorLine, h, p } from './ui.ts';

/** What lies in the browser's storage. None of it helps without the passkey. */
export type Locked = { id: string; salt: string; iv: string; sealed: string };
export type Lock = { id: Buf; salt: Buf; key: CryptoKey };
type Buf = Uint8Array<ArrayBuffer>;
const buf = (hex: string) => fromHex(hex) as Buf;
const random = (n: number): Buf => crypto.getRandomValues(new Uint8Array(n));
const utf8 = (s: string) => new TextEncoder().encode(s) as Buf;

/** Some browsers inside other apps never answer: then it is a no. */
export const canLock = async (): Promise<boolean> => typeof PublicKeyCredential === 'function'
  && Promise.race([PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false), new Promise<false>((no) => setTimeout(() => no(false), 3000))]);

/** Browsers inside other apps, such as X or Telegram, have no passkeys, so a phone without them is probably in one. */
export const onPhone = /Android|iPhone|iPad|iPod/.test(navigator.userAgent);
/** The way out of there. The link stays whole, with what an agent put behind the #, and is copied only when tapped. `tried`: a passkey was refused, perhaps only by the owner. */
export function elsewhere(url: string, without: string, next: () => unknown, tried = false): Node[] {
  const error = errorLine(), copied = h('p', { role: 'status' });
  return [h('h2', {}, `${tried ? 'Or o' : 'O'}pen this page in Safari or Chrome`), p(tried ? 'If it fails again, you are probably inside another app, such as X or Telegram, where it cannot work. Copy the link and paste it into Safari or Chrome.' : 'This browser cannot lock your key. You are probably inside another app, such as X or Telegram. Copy the link and paste it into Safari or Chrome. If you are there already, this phone cannot lock the key: go on without a lock.'),
    h('p', { className: 'command' }, url), button('Copy the link', async () => {
      await Promise.resolve().then(() => navigator.clipboard.writeText(url)).catch(() => { throw new Error('this app does not let the page copy. Hold the link above to copy it'); });
      copied.textContent = 'Copied. Now paste it into Safari or Chrome.';
    }, error), copied, button('Go on without a lock', next, error, false), h('p', { className: 'dim' }, without), error];
}

/** What the front page keeps about its wallet. `locked` is null if this phone cannot encrypt, or must not hold the key. */
export type Saved = { address: string; publicKey: string; locked: Locked | null; paid?: boolean; /** The last payment, until it is known to have arrived. */ last?: string; /** The agent's own account, once the owner has put spending money into it. */ pocket?: string; /** The agent's key at that time: another agent has another account. */ pocketOf?: string; /** When the agent will sign the new key of this phone. */ until?: number };
type Storage = { getItem(k: string): string | null; setItem(k: string, v: string): void };
export const recordSlot = (network: string) => `wallet:${network}`;
export function record(store: Storage, network: string): Saved | null {
  const s = JSON.parse(store.getItem(recordSlot(network)) ?? 'null') as Saved | null;
  return s && /^0x[0-9a-f]{40}$/.test(s.address) && /^0x[0-9a-f]{80}$/.test(s.publicKey) ? s : null;
}
/** Does this browser hold this key of the account, or one on its way (`next`)? */
export const holdsKey = (store: Storage, network: string, address: Bytes, key: Bytes, publicKey: (seed: Bytes) => Bytes) =>
  ['phone', 'next'].map((kind) => store.getItem(`${kind}:${network}:${toHex(address)}`)).filter((x) => x !== null)
    .some((x) => (x.startsWith('0x') ? toHex(publicKey(fromHex(x))) : (JSON.parse(x) as Saved).publicKey) === toHex(key));
/** With three keys the 24 words are the paper key. A phone that kept it too would hold two of the three. */
export function dropPaperKey(store: Storage, network: string, v: { address: Bytes; keys: Bytes[] }, publicKey: (seed: Bytes) => Bytes) {
  const s = record(store, network);
  // Only if the account really holds both: this phone's own key, and this one as the paper key.
  if (s?.locked && s.address === toHex(v.address) && s.publicKey === toHex(v.keys[2]) && holdsKey(store, network, v.address, v.keys[0], publicKey)) store.setItem(recordSlot(network), JSON.stringify({ ...s, locked: null }));
}

const refused = (e: Error): never => {
  throw new Error(e.name === 'NotAllowedError' ? 'the phone did not confirm it was you. Try again' : `this phone's lock did not work: ${e.message}`);
};
async function derive(output: BufferSource, salt: Buf): Promise<CryptoKey> {
  const raw = await crypto.subtle.importKey('raw', output, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: utf8('pq-frames phone key 1') }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function ask(id: Buf, salt: Buf): Promise<CryptoKey | null> {
  const c = (await navigator.credentials.get({ publicKey: {
    challenge: random(32), timeout: 60_000, allowCredentials: [{ type: 'public-key', id }], userVerification: 'required', extensions: { prf: { eval: { first: salt } } },
  } }).catch(refused)) as PublicKeyCredential;
  const first = c.getClientExtensionResults().prf?.results?.first;
  return first ? derive(first, salt) : null;
}

/** Makes a passkey. Null if this phone's passkeys cannot encrypt. */
export async function newLock(): Promise<Lock | null> {
  const salt = random(32);
  const c = (await navigator.credentials.create({ publicKey: {
    challenge: random(32), timeout: 60_000, rp: { name: 'Post-quantum wallet' }, user: { id: random(16), name: 'My wallet', displayName: 'My wallet' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' }, extensions: { prf: { eval: { first: salt } } },
  } }).catch(refused)) as PublicKeyCredential;
  const { prf } = c.getClientExtensionResults();
  const id = new Uint8Array(c.rawId);
  // Some phones answer at once, others only when the passkey is used.
  const key = prf?.results?.first ? await derive(prf.results.first, salt) : prf?.enabled ? await ask(id, salt) : null;
  return key && { id, salt, key };
}

/** `about` says whose key this is; it opens only for the same. */
export async function seal(lock: Lock, secret: Bytes, about: string): Promise<Locked> {
  const iv = random(12);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(about) }, lock.key, concat(secret) as Buf);
  return { id: toHex(lock.id), salt: toHex(lock.salt), iv: toHex(iv), sealed: toHex(new Uint8Array(sealed)) };
}

/** Gives the secret, and the lock too, so that another secret can go under it without asking again. */
export async function unlock(l: Locked, about: string): Promise<{ secret: Bytes; lock: Lock }> {
  const [id, salt] = [buf(l.id), buf(l.salt)];
  const key = await ask(id, salt);
  if (!key) throw new Error('this phone can no longer open the key: use your 24 words');
  const secret = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(l.iv), additionalData: utf8(about) }, key, buf(l.sealed))
    .catch(() => { throw new Error('this phone can no longer open the key: use your 24 words'); }));
  return { secret, lock: { id, salt, key } };
}
