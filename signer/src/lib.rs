//! The C ABI the wallet calls. One static buffer, no allocator games, no randomness: the seed comes from the caller.
//!
//! Buffer layout: seed (32) | public key (40) | message (40) | signature (6772).
//! `keygen` reads the seed and writes the key. `sign` reads seed and message, writes key and signature.
//! `verify` reads key, message, signature. `wipe` zeroes the buffer; the caller calls it after every use.

use core::ptr::{addr_of, addr_of_mut, write_volatile};
use lean_sphincs::{
    LeanSphincsExpandedSecretKey, LeanSphincsPublicKey, LeanSphincsSignature, MESSAGE_LEN, PUB_KEY_SIZE,
    SECRET_KEY_LEN, SIG_SIZE, verify as verify_signature,
};

const PK: usize = SECRET_KEY_LEN;
const MSG: usize = PK + PUB_KEY_SIZE;
const SIG: usize = MSG + MESSAGE_LEN;
const LEN: usize = SIG + SIG_SIZE;

const _: () = assert!(LEN == 6884);

static mut BUF: [u8; LEN] = [0; LEN];

fn read<const L: usize>(at: usize) -> [u8; L] {
    // WebAssembly without threads: nothing else touches the buffer during a call.
    let buf = unsafe { &*addr_of!(BUF) };
    buf[at..at + L].try_into().unwrap()
}

fn write(at: usize, bytes: &[u8]) {
    let buf = unsafe { &mut *addr_of_mut!(BUF) };
    buf[at..at + bytes.len()].copy_from_slice(bytes);
}

#[unsafe(no_mangle)]
pub extern "C" fn buffer() -> *mut u8 {
    addr_of_mut!(BUF).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn buffer_len() -> usize {
    LEN
}

#[unsafe(no_mangle)]
pub extern "C" fn keygen() {
    let key = LeanSphincsExpandedSecretKey::new(&read::<SECRET_KEY_LEN>(0));
    write(PK, &key.public_key().to_bytes());
}

#[unsafe(no_mangle)]
pub extern "C" fn sign() {
    let key = LeanSphincsExpandedSecretKey::new(&read::<SECRET_KEY_LEN>(0));
    write(PK, &key.public_key().to_bytes());
    write(SIG, &key.sign(&read::<MESSAGE_LEN>(MSG)).to_bytes());
}

/// 1 if the signature is valid, else 0.
#[unsafe(no_mangle)]
pub extern "C" fn verify() -> u32 {
    let pk = LeanSphincsPublicKey::from_bytes(&read::<PUB_KEY_SIZE>(PK));
    let sig = LeanSphincsSignature::from_bytes(&read::<SIG_SIZE>(SIG));
    u32::from(verify_signature(&pk, &read::<MESSAGE_LEN>(MSG), &sig))
}

#[unsafe(no_mangle)]
pub extern "C" fn wipe() {
    for i in 0..LEN {
        unsafe { write_volatile(addr_of_mut!(BUF).cast::<u8>().add(i), 0) };
    }
}
