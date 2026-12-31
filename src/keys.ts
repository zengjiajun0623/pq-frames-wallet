/**
 * Keys. The post-quantum key comes from a 24-word phrase by the derivation of ethereum/lean-sphincs
 * (wallet/key-derivation.md): HMAC-SHA512 only, path m/44'/1272979177'/account'/0'/index'. This wallet always uses
 * account 0 and index 0. Changing the key means new words: if the old words leaked, every key made from them did too.
 */
import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { entropyToMnemonic, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { concat, equal, keccak, uintBytes, type Bytes } from './bytes.ts';

const HARDENED = 0x80000000;
const PATH_SCHEME = 1272979177;

/** 24 words from the platform's random generator, and from nothing else. */
export function newPhrase(): string {
  const entropy = crypto.getRandomValues(new Uint8Array(32));
  try {
    return entropyToMnemonic(entropy, wordlist);
  } finally {
    entropy.fill(0);
  }
}

/** The words of a text. The first four letters name exactly one word of the list, so they are enough. */
export const toWords = (text: string) => text.normalize('NFKD').toLowerCase().split(/[^a-z]+/).filter(Boolean)
  .map((w) => (w.length < 4 || wordlist.includes(w) ? w : wordlist.find((x) => x.startsWith(w)) ?? w));

/** Where somebody is who types 24 words, and the first word that cannot be right. Only a help: `normalizePhrase` decides. */
export function wordsSoFar(text: string): { at: number; wrong: number } {
  const words = toWords(text), open = /[a-z]$/i.test(text);
  const wrong = words.findIndex((w, i) => !(open && i === words.length - 1 ? wordlist.some((x) => x.startsWith(w)) : wordlist.includes(w)));
  return { at: words.length + (open ? 0 : 1), wrong: wrong + 1 };
}

export function normalizePhrase(text: string): string {
  const words = toWords(text);
  const phrase = words.join(' ');
  if (words.length !== 24) throw new Error(`these must be 24 words, but there are ${words.length}`);
  const odd = words.findIndex((w) => !wordlist.includes(w));
  if (odd >= 0) throw new Error(`word ${odd + 1} is not one of the words that a wallet uses. Look at your paper again`);
  if (!validateMnemonic(phrase, wordlist)) throw new Error('these 24 words do not belong together: one is wrong, or two have changed places. Look at your paper again');
  return phrase;
}

/** The leanSPHINCS seed of key number `index` of `account`. */
export function pqSeed(phrase: string, index = 0, account = 0, passphrase = ''): Bytes {
  for (const n of [index, account]) if (!Number.isInteger(n) || n < 0 || n >= HARDENED) throw new Error('bad key index');
  let node = hmac(sha512, new TextEncoder().encode('leanSPHINCS seed'), mnemonicToSeedSync(normalizePhrase(phrase), passphrase));
  for (const level of [44, PATH_SCHEME, account, 0, index])
    node = hmac(sha512, node.slice(32), concat(Uint8Array.of(0), node.slice(0, 32), uintBytes(HARDENED + level, 4)));
  return node.slice(0, 32);
}

// ---- the old ECDSA key ----

export function newEcdsaKey(): Bytes {
  // Rejection sampling: 32 random bytes are a key unless they are zero or above the group order.
  for (;;) {
    const key = crypto.getRandomValues(new Uint8Array(32));
    if (secp256k1.utils.isValidSecretKey(key)) return key;
  }
}

export function ecdsaAddress(key: Bytes): Bytes {
  if (!secp256k1.utils.isValidSecretKey(key)) throw new Error('not a valid ECDSA private key');
  return keccak(secp256k1.getPublicKey(key, false).slice(1)).slice(12);
}

/** `v || r || s` as the protocol verifier wants it: v is 0 or 1, s is low. Checked by recovery before it is returned. */
export function ecdsaSign(key: Bytes, digest: Bytes, expected: Bytes): Bytes {
  if (digest.length !== 32) throw new Error('ECDSA: a digest has 32 bytes');
  const sig = secp256k1.sign(digest, key, { prehash: false, lowS: true, format: 'recovered' });
  if (sig[0] > 1) throw new Error('ECDSA: unusable recovery id');
  if (!equal(ecdsaRecover(digest, sig), expected)) throw new Error('ECDSA: the key belongs to another address');
  return sig;
}

export function ecdsaRecover(digest: Bytes, sig: Bytes): Bytes {
  const pk = secp256k1.Signature.fromBytes(sig, 'recovered').recoverPublicKey(digest);
  return keccak(pk.toBytes(false).slice(1)).slice(12);
}

