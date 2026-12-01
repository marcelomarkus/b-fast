use crate::PyObject;
use ahash::AHashMap;
use chacha20poly1305::aead::{Aead, Generate, KeyInit};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use pyo3::prelude::*;
use pyo3::types::PyBytes;
use std::collections::VecDeque;
use std::fmt;
use std::sync::RwLock;
use std::time::{Duration, Instant};

pub const KEY_SIZE: usize = 32;
pub const SESSION_ID_SIZE: usize = 16;
pub const NONCE_SIZE: usize = 12;
pub const TAG_SIZE: usize = 16;
pub const HEADER_SIZE: usize = 4; // b"BF" + format byte + version byte
pub const OVERHEAD_SIZE: usize = HEADER_SIZE + NONCE_SIZE + TAG_SIZE; // 4 + 12 + 16 = 32 bytes

pub const FORMAT_STANDARD_UNCOMPRESSED: u8 = 0x01;
pub const FORMAT_STANDARD_COMPRESSED: u8 = 0x02;
pub const FORMAT_ENCRYPTED_UNCOMPRESSED: u8 = 0x81;
pub const FORMAT_ENCRYPTED_COMPRESSED: u8 = 0x82;

pub const FLAG_ENCRYPTED: u8 = 0x80;

#[derive(Debug)]
pub enum CryptoError {
    InvalidKeySize(usize),
    BufferTooSmall(usize),
    InvalidMagic,
    NotEncrypted,
    AuthenticationFailed,
    DecompressionFailed,
    InvalidPublicKey,
    InvalidEncoding,
}

impl fmt::Display for CryptoError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CryptoError::InvalidKeySize(size) => {
                write!(f, "Invalid key size: expected 32 bytes, got {}", size)
            }
            CryptoError::BufferTooSmall(size) => {
                write!(f, "Buffer too small for encrypted payload: {} bytes", size)
            }
            CryptoError::InvalidMagic => write!(f, "Invalid B-FAST magic header"),
            CryptoError::NotEncrypted => write!(f, "Payload is not encrypted"),
            CryptoError::AuthenticationFailed => {
                write!(f, "Cryptographic authentication failed: invalid key or corrupted/tampered payload")
            }
            CryptoError::DecompressionFailed => {
                write!(f, "Decompression failed on decrypted payload")
            }
            CryptoError::InvalidPublicKey => {
                write!(f, "Invalid or low-order ephemeral public key")
            }
            CryptoError::InvalidEncoding => {
                write!(f, "Invalid key exchange header encoding")
            }
        }
    }
}

impl std::error::Error for CryptoError {}

/// Generate a cryptographically secure 32-byte (256-bit) key.
#[inline]
pub fn generate_key() -> [u8; KEY_SIZE] {
    let key = Key::generate();
    let mut out = [0u8; KEY_SIZE];
    out.copy_from_slice(&key);
    out
}

/// Check if a given slice is an encrypted B-FAST payload
#[inline(always)]
pub fn is_encrypted_payload(data: &[u8]) -> bool {
    data.len() >= HEADER_SIZE && &data[0..2] == b"BF" && (data[2] & FLAG_ENCRYPTED != 0)
}

/// Encrypt a B-FAST payload (already compressed or raw).
///
/// Output format:
/// [0..2]   Magic: b"BF"
/// [2]      Format: 0x82 (Compressed) or 0x81 (Uncompressed)
/// [3]      Version / Reserved: 0x00
/// [4..16]  Nonce (12 bytes)
/// [16..]   Ciphertext + Authentication Tag (16 bytes appended by AEAD)
pub fn encrypt_payload(
    plaintext: &[u8],
    key_bytes: &[u8],
    is_compressed: bool,
) -> Result<Vec<u8>, CryptoError> {
    let key = Key::try_from(key_bytes).map_err(|_| CryptoError::InvalidKeySize(key_bytes.len()))?;
    let cipher = ChaCha20Poly1305::new(&key);

    let nonce = Nonce::generate();

    let format_byte = if is_compressed {
        FORMAT_ENCRYPTED_COMPRESSED
    } else {
        FORMAT_ENCRYPTED_UNCOMPRESSED
    };

    // Associated Data: Magic (2B) + Format (1B) + Version (1B) + Nonce (12B)
    // Binding the header and nonce to the Poly1305 MAC prevents header manipulation attacks.
    let mut ad = [0u8; HEADER_SIZE + NONCE_SIZE];
    ad[0..2].copy_from_slice(b"BF");
    ad[2] = format_byte;
    ad[3] = 0x00;
    ad[4..16].copy_from_slice(&nonce);

    let payload = chacha20poly1305::aead::Payload {
        msg: plaintext,
        aad: &ad,
    };

    let ciphertext_and_tag = cipher
        .encrypt(&nonce, payload)
        .map_err(|_| CryptoError::AuthenticationFailed)?;

    // Assemble final output buffer:
    // [Header 4B] + [Nonce 12B] + [Ciphertext + Tag]
    let total_size = HEADER_SIZE + NONCE_SIZE + ciphertext_and_tag.len();
    let mut out = Vec::with_capacity(total_size);
    out.extend_from_slice(&ad);
    out.extend_from_slice(&ciphertext_and_tag);

    Ok(out)
}

/// Decrypt an encrypted B-FAST payload.
/// Returns (decrypted_plaintext, is_compressed).
pub fn decrypt_payload(
    encrypted_data: &[u8],
    key_bytes: &[u8],
) -> Result<(Vec<u8>, bool), CryptoError> {
    let key = Key::try_from(key_bytes).map_err(|_| CryptoError::InvalidKeySize(key_bytes.len()))?;

    if encrypted_data.len() < OVERHEAD_SIZE {
        return Err(CryptoError::BufferTooSmall(encrypted_data.len()));
    }

    if &encrypted_data[0..2] != b"BF" {
        return Err(CryptoError::InvalidMagic);
    }

    let format_byte = encrypted_data[2];
    if (format_byte & FLAG_ENCRYPTED) == 0 {
        return Err(CryptoError::NotEncrypted);
    }
    let is_compressed = format_byte == FORMAT_ENCRYPTED_COMPRESSED;

    let nonce_bytes = &encrypted_data[HEADER_SIZE..HEADER_SIZE + NONCE_SIZE];
    let nonce =
        Nonce::try_from(nonce_bytes).map_err(|_| CryptoError::BufferTooSmall(nonce_bytes.len()))?;

    let ciphertext_and_tag = &encrypted_data[HEADER_SIZE + NONCE_SIZE..];

    let cipher = ChaCha20Poly1305::new(&key);

    let ad = &encrypted_data[0..HEADER_SIZE + NONCE_SIZE];
    let payload = chacha20poly1305::aead::Payload {
        msg: ciphertext_and_tag,
        aad: ad,
    };

    let plaintext = cipher
        .decrypt(&nonce, payload)
        .map_err(|_| CryptoError::AuthenticationFailed)?;

    Ok((plaintext, is_compressed))
}

/// Encrypt a single frame payload for streaming.
/// Frame payload output format:
/// [0..12]  Nonce (12 bytes)
/// [12..]   Ciphertext + Tag (16 bytes appended by AEAD)
pub fn encrypt_frame_payload(
    plaintext: &[u8],
    key_bytes: &[u8],
    is_compressed: bool,
) -> Result<Vec<u8>, CryptoError> {
    let key = Key::try_from(key_bytes).map_err(|_| CryptoError::InvalidKeySize(key_bytes.len()))?;
    let cipher = ChaCha20Poly1305::new(&key);
    let nonce = Nonce::generate();

    let flags = if is_compressed { 0x01u8 } else { 0x00u8 };
    let ad = [crate::streaming::FRAME_ENCRYPTED, flags];

    let payload = chacha20poly1305::aead::Payload {
        msg: plaintext,
        aad: &ad,
    };

    let ciphertext_and_tag = cipher
        .encrypt(&nonce, payload)
        .map_err(|_| CryptoError::AuthenticationFailed)?;

    let mut out = Vec::with_capacity(NONCE_SIZE + ciphertext_and_tag.len());
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ciphertext_and_tag);
    Ok(out)
}

/// Decrypt a single frame payload from streaming.
/// Returns the decrypted frame plaintext.
pub fn decrypt_frame_payload(
    frame_payload: &[u8],
    key_bytes: &[u8],
    flags: u8,
) -> Result<Vec<u8>, CryptoError> {
    let key = Key::try_from(key_bytes).map_err(|_| CryptoError::InvalidKeySize(key_bytes.len()))?;
    if frame_payload.len() < NONCE_SIZE + TAG_SIZE {
        return Err(CryptoError::BufferTooSmall(frame_payload.len()));
    }

    let nonce_bytes = &frame_payload[0..NONCE_SIZE];
    let nonce =
        Nonce::try_from(nonce_bytes).map_err(|_| CryptoError::BufferTooSmall(nonce_bytes.len()))?;

    let ciphertext_and_tag = &frame_payload[NONCE_SIZE..];
    let cipher = ChaCha20Poly1305::new(&key);

    let ad = [crate::streaming::FRAME_ENCRYPTED, flags];
    let payload = chacha20poly1305::aead::Payload {
        msg: ciphertext_and_tag,
        aad: &ad,
    };

    let plaintext = cipher
        .decrypt(&nonce, payload)
        .map_err(|_| CryptoError::AuthenticationFailed)?;

    Ok(plaintext)
}

// ============================================================================
// Ephemeral Key Exchange & Universal Session Negotiation
// ============================================================================

type Gf = [i64; 16];

const GF_ZERO: Gf = [0; 16];
const GF_ONE: Gf = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const GF_121665: Gf = [0xDB41, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const BASEPOINT_9: [u8; 32] = [
    9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
];

#[inline]
fn car25519(o: &mut Gf) {
    for i in 0..16 {
        o[i] += 1 << 16;
        let c = o[i] >> 16;
        if i < 15 {
            o[i + 1] += c - 1;
        } else {
            o[0] += 38 * (c - 1);
        }
        o[i] -= c << 16;
    }
}

#[inline]
fn sel25519(p: &mut Gf, q: &mut Gf, b: i64) {
    let c = !(b - 1);
    for i in 0..16 {
        let t = c & (p[i] ^ q[i]);
        p[i] ^= t;
        q[i] ^= t;
    }
}

#[inline]
fn unpack25519(n: &[u8; 32]) -> Gf {
    let mut o = GF_ZERO;
    for i in 0..16 {
        o[i] = (n[2 * i] as i64) + ((n[2 * i + 1] as i64) << 8);
    }
    o[15] &= 0x7fff;
    o
}

#[inline]
fn pack25519(n: &Gf) -> [u8; 32] {
    let mut t = *n;
    let mut m = GF_ZERO;
    car25519(&mut t);
    car25519(&mut t);
    car25519(&mut t);
    for _ in 0..2 {
        m[0] = t[0] - 0xffed;
        for i in 1..15 {
            m[i] = t[i] - 0xffff - ((m[i - 1] >> 16) & 1);
            m[i - 1] &= 0xffff;
        }
        m[15] = t[15] - 0x7fff - ((m[14] >> 16) & 1);
        let b = (m[15] >> 16) & 1;
        m[14] &= 0xffff;
        sel25519(&mut t, &mut m, 1 - b);
    }
    let mut out = [0u8; 32];
    for i in 0..16 {
        out[2 * i] = (t[i] & 0xff) as u8;
        out[2 * i + 1] = ((t[i] >> 8) & 0xff) as u8;
    }
    out
}

#[inline]
fn add25519(a: &Gf, b: &Gf) -> Gf {
    let mut o = GF_ZERO;
    for i in 0..16 {
        o[i] = a[i] + b[i];
    }
    o
}

#[inline]
fn sub25519(a: &Gf, b: &Gf) -> Gf {
    let mut o = GF_ZERO;
    for i in 0..16 {
        o[i] = a[i] - b[i];
    }
    o
}

#[inline]
fn mul25519(a: &Gf, b: &Gf) -> Gf {
    let mut t = [0i64; 31];
    for i in 0..16 {
        for j in 0..16 {
            t[i + j] += a[i] * b[j];
        }
    }
    for i in 0..15 {
        t[i] += 38 * t[i + 16];
    }
    let mut o = GF_ZERO;
    o.copy_from_slice(&t[0..16]);
    car25519(&mut o);
    car25519(&mut o);
    o
}

#[inline]
fn sqr25519(a: &Gf) -> Gf {
    mul25519(a, a)
}

#[inline]
fn inv25519(i: &Gf) -> Gf {
    let mut c = *i;
    for a in (0..=253).rev() {
        c = sqr25519(&c);
        if a != 2 && a != 4 {
            c = mul25519(&c, i);
        }
    }
    c
}

/// RFC 7748 X25519 scalar multiplication
pub fn x25519_raw(scalar: &[u8; 32], point: &[u8; 32]) -> [u8; 32] {
    let mut z = *scalar;
    z[0] &= 248;
    z[31] = (z[31] & 127) | 64;

    let x1 = unpack25519(point);
    let mut x2 = GF_ONE;
    let mut z2 = GF_ZERO;
    let mut x3 = x1;
    let mut z3 = GF_ONE;

    let mut swap: i64 = 0;
    for pos in (0..=254).rev() {
        let b = ((z[pos >> 3] >> (pos & 7)) & 1) as i64;
        swap ^= b;
        sel25519(&mut x2, &mut x3, swap);
        sel25519(&mut z2, &mut z3, swap);
        swap = b;

        let a = add25519(&x2, &z2);
        let aa = sqr25519(&a);
        let b_sub = sub25519(&x2, &z2);
        let bb = sqr25519(&b_sub);
        let e = sub25519(&aa, &bb);
        let c = add25519(&x3, &z3);
        let d = sub25519(&x3, &z3);
        let da = mul25519(&d, &a);
        let cb = mul25519(&c, &b_sub);

        let sum = add25519(&da, &cb);
        x3 = sqr25519(&sum);
        let diff = sub25519(&da, &cb);
        let diff_sq = sqr25519(&diff);
        z3 = mul25519(&x1, &diff_sq);
        x2 = mul25519(&aa, &bb);
        let a24_e = mul25519(&GF_121665, &e);
        let aa_plus = add25519(&aa, &a24_e);
        z2 = mul25519(&e, &aa_plus);
    }

    sel25519(&mut x2, &mut x3, swap);
    sel25519(&mut z2, &mut z3, swap);

    let z2_inv = inv25519(&z2);
    let res = mul25519(&x2, &z2_inv);
    pack25519(&res)
}

/// Compute public key from 32-byte private scalar
#[inline]
pub fn x25519_public_key(private_key: &[u8; 32]) -> [u8; 32] {
    x25519_raw(private_key, &BASEPOINT_9)
}

/// Generate an ephemeral (private_key, public_key) pair
pub fn generate_keypair_raw() -> ([u8; 32], [u8; 32]) {
    let mut sk = generate_key();
    sk[0] &= 248;
    sk[31] = (sk[31] & 127) | 64;
    let pk = x25519_public_key(&sk);
    (sk, pk)
}

/// Compute X25519 shared secret, rejecting all-zero low-order points in constant time
pub fn x25519_shared_secret(
    private_key: &[u8; 32],
    peer_public_key: &[u8; 32],
) -> Result<[u8; 32], CryptoError> {
    let shared = x25519_raw(private_key, peer_public_key);
    let mut acc: u8 = 0;
    for &b in &shared {
        acc |= b;
    }
    if acc == 0 {
        return Err(CryptoError::InvalidPublicKey);
    }
    Ok(shared)
}

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

/// Standard FIPS 180-4 SHA-256 digest
pub fn sha256(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (data.len() as u64) * 8;
    let mut padded = Vec::with_capacity((data.len() + 9).div_ceil(64) * 64);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let mut a = h[0];
        let mut b = h[1];
        let mut c = h[2];
        let mut d = h[3];
        let mut e = h[4];
        let mut f = h[5];
        let mut g = h[6];
        let mut hh = h[7];

        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for (i, &word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

/// Derive a domain-separated 32-byte symmetric session key binding both public keys
pub fn derive_session_key(
    shared_secret: &[u8; 32],
    client_pub: &[u8; 32],
    server_pub: &[u8; 32],
) -> [u8; 32] {
    let mut input = [0u8; 18 + 32 + 32 + 32];
    input[0..18].copy_from_slice(b"BFAST-AUTO-E2EE-V1");
    input[18..50].copy_from_slice(shared_secret);
    input[50..82].copy_from_slice(client_pub);
    input[82..114].copy_from_slice(server_pub);
    sha256(&input)
}

/// Derive symmetric session key directly from private key and peer public key
pub fn derive_shared_key_raw(
    private_key: &[u8],
    peer_public_key: &[u8],
    is_initiator: bool,
) -> Result<[u8; 32], CryptoError> {
    let sk: &[u8; 32] = private_key
        .try_into()
        .map_err(|_| CryptoError::InvalidKeySize(private_key.len()))?;
    let peer_pk: &[u8; 32] = peer_public_key
        .try_into()
        .map_err(|_| CryptoError::InvalidKeySize(peer_public_key.len()))?;
    let my_pk = x25519_public_key(sk);
    let shared = x25519_shared_secret(sk, peer_pk)?;
    if is_initiator {
        Ok(derive_session_key(&shared, &my_pk, peer_pk))
    } else {
        Ok(derive_session_key(&shared, peer_pk, &my_pk))
    }
}

const B64URL_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// RFC 4648 Section 5 Base64URL encoding without padding
pub fn base64url_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() * 4).div_ceil(3));
    let mut i = 0;
    while i + 3 <= data.len() {
        let n = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8) | (data[i + 2] as u32);
        out.push(B64URL_ALPHABET[((n >> 18) & 63) as usize] as char);
        out.push(B64URL_ALPHABET[((n >> 12) & 63) as usize] as char);
        out.push(B64URL_ALPHABET[((n >> 6) & 63) as usize] as char);
        out.push(B64URL_ALPHABET[(n & 63) as usize] as char);
        i += 3;
    }
    let rem = data.len() - i;
    if rem == 1 {
        let n = (data[i] as u32) << 16;
        out.push(B64URL_ALPHABET[((n >> 18) & 63) as usize] as char);
        out.push(B64URL_ALPHABET[((n >> 12) & 63) as usize] as char);
    } else if rem == 2 {
        let n = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8);
        out.push(B64URL_ALPHABET[((n >> 18) & 63) as usize] as char);
        out.push(B64URL_ALPHABET[((n >> 12) & 63) as usize] as char);
        out.push(B64URL_ALPHABET[((n >> 6) & 63) as usize] as char);
    }
    out
}

#[inline]
fn b64url_val(b: u8) -> Option<u32> {
    match b {
        b'A'..=b'Z' => Some((b - b'A') as u32),
        b'a'..=b'z' => Some((b - b'a' + 26) as u32),
        b'0'..=b'9' => Some((b - b'0' + 52) as u32),
        b'-' | b'+' => Some(62),
        b'_' | b'/' => Some(63),
        _ => None,
    }
}

/// RFC 4648 Section 5 Base64URL decoding (accepts optional '=' padding)
pub fn base64url_decode(input: &str) -> Result<Vec<u8>, CryptoError> {
    let trimmed = input.trim().trim_end_matches('=');
    let bytes = trimmed.as_bytes();
    if bytes.len() % 4 == 1 {
        return Err(CryptoError::InvalidEncoding);
    }
    let mut out = Vec::with_capacity((bytes.len() * 3) / 4);
    let mut i = 0;
    while i + 4 <= bytes.len() {
        let v0 = b64url_val(bytes[i]).ok_or(CryptoError::InvalidEncoding)?;
        let v1 = b64url_val(bytes[i + 1]).ok_or(CryptoError::InvalidEncoding)?;
        let v2 = b64url_val(bytes[i + 2]).ok_or(CryptoError::InvalidEncoding)?;
        let v3 = b64url_val(bytes[i + 3]).ok_or(CryptoError::InvalidEncoding)?;
        let n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
        out.push(((n >> 16) & 0xff) as u8);
        out.push(((n >> 8) & 0xff) as u8);
        out.push((n & 0xff) as u8);
        i += 4;
    }
    let rem = bytes.len() - i;
    if rem == 2 {
        let v0 = b64url_val(bytes[i]).ok_or(CryptoError::InvalidEncoding)?;
        let v1 = b64url_val(bytes[i + 1]).ok_or(CryptoError::InvalidEncoding)?;
        let n = (v0 << 18) | (v1 << 12);
        out.push(((n >> 16) & 0xff) as u8);
    } else if rem == 3 {
        let v0 = b64url_val(bytes[i]).ok_or(CryptoError::InvalidEncoding)?;
        let v1 = b64url_val(bytes[i + 1]).ok_or(CryptoError::InvalidEncoding)?;
        let v2 = b64url_val(bytes[i + 2]).ok_or(CryptoError::InvalidEncoding)?;
        let n = (v0 << 18) | (v1 << 12) | (v2 << 6);
        out.push(((n >> 16) & 0xff) as u8);
        out.push(((n >> 8) & 0xff) as u8);
    }
    Ok(out)
}

struct SessionEntry {
    key: [u8; KEY_SIZE],
    expires_at: Instant,
}

struct SessionStore {
    map: AHashMap<[u8; SESSION_ID_SIZE], SessionEntry>,
    order: VecDeque<[u8; SESSION_ID_SIZE]>,
}

/// Thread-safe ephemeral session negotiator for framework-agnostic Auto-E2EE.
#[pyclass]
pub struct BFastSessionManager {
    store: RwLock<SessionStore>,
    ttl: Duration,
    max_sessions: usize,
}

pub type NegotiatedSession = ([u8; KEY_SIZE], Option<String>, String);

impl BFastSessionManager {
    pub fn negotiate_internal(
        &self,
        client_pub_b64: Option<&str>,
        session_id_b64: Option<&str>,
    ) -> Result<Option<NegotiatedSession>, CryptoError> {
        let now = Instant::now();

        // 1. Fast-path: lookup cached session (~100ns read lock)
        if let Some(sid_str) = session_id_b64 {
            if !sid_str.is_empty() {
                if let Ok(sid_vec) = base64url_decode(sid_str) {
                    if let Ok(sid) = <[u8; SESSION_ID_SIZE]>::try_from(sid_vec.as_slice()) {
                        let guard = self.store.read().unwrap();
                        if let Some(entry) = guard.map.get(&sid) {
                            if now < entry.expires_at {
                                return Ok(Some((entry.key, None, sid_str.trim().to_string())));
                            }
                        }
                    }
                }
            }
        }

        // 2. 0-RTT Ephemeral Handshake (or transparent auto-heal if session expired)
        let client_b64 = match client_pub_b64 {
            Some(s) if !s.trim().is_empty() => s.trim(),
            _ => return Ok(None),
        };

        let client_pk_vec = base64url_decode(client_b64)?;
        let client_pk: [u8; 32] = client_pk_vec
            .as_slice()
            .try_into()
            .map_err(|_| CryptoError::InvalidKeySize(client_pk_vec.len()))?;

        let (server_sk, server_pk) = generate_keypair_raw();
        let shared = x25519_shared_secret(&server_sk, &client_pk)?;
        let derived_key = derive_session_key(&shared, &client_pk, &server_pk);

        let rand_32 = generate_key();
        let mut new_sid = [0u8; SESSION_ID_SIZE];
        new_sid.copy_from_slice(&rand_32[0..SESSION_ID_SIZE]);

        let expires_at = now + self.ttl;
        {
            let mut guard = self.store.write().unwrap();
            // Evict expired or oldest entries when at capacity
            while guard.map.len() >= self.max_sessions && !guard.order.is_empty() {
                if let Some(oldest_sid) = guard.order.pop_front() {
                    guard.map.remove(&oldest_sid);
                }
            }
            guard.map.insert(
                new_sid,
                SessionEntry {
                    key: derived_key,
                    expires_at,
                },
            );
            guard.order.push_back(new_sid);
        }

        let server_pk_b64 = base64url_encode(&server_pk);
        let new_sid_b64 = base64url_encode(&new_sid);
        Ok(Some((derived_key, Some(server_pk_b64), new_sid_b64)))
    }

    pub fn lookup_internal(&self, session_id_b64: &str) -> Option<[u8; KEY_SIZE]> {
        let sid_vec = base64url_decode(session_id_b64).ok()?;
        let sid: [u8; SESSION_ID_SIZE] = sid_vec.as_slice().try_into().ok()?;
        let now = Instant::now();
        let guard = self.store.read().unwrap();
        let entry = guard.map.get(&sid)?;
        if now < entry.expires_at {
            Some(entry.key)
        } else {
            None
        }
    }
}

#[pymethods]
impl BFastSessionManager {
    #[new]
    #[pyo3(signature = (ttl_seconds = 3600, max_sessions = 10000))]
    pub fn new(ttl_seconds: u64, max_sessions: usize) -> Self {
        let cap = max_sessions.max(1);
        Self {
            store: RwLock::new(SessionStore {
                map: AHashMap::with_capacity(cap.min(1024)),
                order: VecDeque::with_capacity(cap.min(1024)),
            }),
            ttl: Duration::from_secs(ttl_seconds.max(1)),
            max_sessions: cap,
        }
    }

    /// Negotiate or resume an ephemeral encrypted session from request header values.
    /// Returns Option<(key_bytes, response_key_exchange_b64, response_session_b64)>.
    #[pyo3(signature = (client_key_exchange = None, session_id = None))]
    pub fn negotiate(
        &self,
        py: Python,
        client_key_exchange: Option<&str>,
        session_id: Option<&str>,
    ) -> PyResult<Option<(PyObject, Option<String>, String)>> {
        match self.negotiate_internal(client_key_exchange, session_id) {
            Ok(Some((key, server_pub_b64, sid_b64))) => {
                let py_key = PyBytes::new(py, &key).unbind().into_any();
                Ok(Some((py_key, server_pub_b64, sid_b64)))
            }
            Ok(None) => Ok(None),
            Err(e) => Err(crate::errors::AuthenticationError::new_err(e.to_string())),
        }
    }

    /// Lookup an active session key by session ID header string.
    pub fn lookup_session(&self, py: Python, session_id: &str) -> PyResult<Option<PyObject>> {
        Ok(self
            .lookup_internal(session_id)
            .map(|k| PyBytes::new(py, &k).unbind().into_any()))
    }

    /// Number of sessions currently stored in memory.
    #[getter]
    pub fn active_sessions(&self) -> usize {
        self.store.read().unwrap().map.len()
    }

    /// Clear all cached sessions.
    pub fn clear(&self) {
        let mut guard = self.store.write().unwrap();
        guard.map.clear();
        guard.order.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex_to_32(hex: &str) -> [u8; 32] {
        let mut out = [0u8; 32];
        for i in 0..32 {
            out[i] = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap();
        }
        out
    }

    #[test]
    fn test_rfc7748_x25519_vectors() {
        let alice_priv =
            hex_to_32("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
        let alice_pub_expected =
            hex_to_32("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a");
        let bob_priv =
            hex_to_32("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb");
        let bob_pub_expected =
            hex_to_32("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f");
        let expected_shared =
            hex_to_32("4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742");

        assert_eq!(x25519_public_key(&alice_priv), alice_pub_expected);
        assert_eq!(x25519_public_key(&bob_priv), bob_pub_expected);

        let shared_a = x25519_shared_secret(&alice_priv, &bob_pub_expected).unwrap();
        let shared_b = x25519_shared_secret(&bob_priv, &alice_pub_expected).unwrap();
        assert_eq!(shared_a, expected_shared);
        assert_eq!(shared_b, expected_shared);
    }

    #[test]
    fn test_x25519_rejects_low_order_zero_point() {
        let (sk, _) = generate_keypair_raw();
        let zero_point = [0u8; 32];
        assert!(matches!(
            x25519_shared_secret(&sk, &zero_point),
            Err(CryptoError::InvalidPublicKey)
        ));
    }

    #[test]
    fn test_fips_sha256_vector() {
        let digest = sha256(b"abc");
        let expected =
            hex_to_32("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(digest, expected);
    }

    #[test]
    fn test_session_manager_0rtt_and_resume() {
        let mgr = BFastSessionManager::new(3600, 128);
        let (client_sk, client_pk) = generate_keypair_raw();
        let client_pk_b64 = base64url_encode(&client_pk);

        // 1. 0-RTT initial request
        let (server_key, resp_pk_b64, sid_b64) = mgr
            .negotiate_internal(Some(&client_pk_b64), None)
            .unwrap()
            .expect("should negotiate");
        let server_pk_vec = base64url_decode(resp_pk_b64.as_ref().unwrap()).unwrap();
        let client_key = derive_shared_key_raw(&client_sk, &server_pk_vec, true).unwrap();
        assert_eq!(server_key, client_key);

        // 2. Subsequent cached session hit (no pubkey re-computation needed)
        let (resumed_key, resumed_pk, resumed_sid) = mgr
            .negotiate_internal(Some(&client_pk_b64), Some(&sid_b64))
            .unwrap()
            .expect("should resume");
        assert_eq!(resumed_key, server_key);
        assert!(resumed_pk.is_none());
        assert_eq!(resumed_sid, sid_b64);

        // 3. Auto-heal when server restarts (unknown session_id + client_pk present)
        let restarted_mgr = BFastSessionManager::new(3600, 128);
        let (healed_key, healed_pk_b64, healed_sid) = restarted_mgr
            .negotiate_internal(Some(&client_pk_b64), Some(&sid_b64))
            .unwrap()
            .expect("should auto-heal");
        assert!(healed_pk_b64.is_some());
        assert_ne!(healed_sid, sid_b64);
        let healed_server_pk = base64url_decode(healed_pk_b64.as_ref().unwrap()).unwrap();
        let healed_client_key = derive_shared_key_raw(&client_sk, &healed_server_pk, true).unwrap();
        assert_eq!(healed_key, healed_client_key);
    }

    #[test]
    fn test_generate_key() {
        let key1 = generate_key();
        let key2 = generate_key();
        assert_eq!(key1.len(), 32);
        assert_eq!(key2.len(), 32);
        assert_ne!(key1, key2);
    }

    #[test]
    fn test_encrypt_decrypt_roundtrip_compressed() {
        let key = generate_key();
        let data = b"Hello, B-FAST Encrypted Wire!";

        let encrypted = encrypt_payload(data, &key, true).expect("encryption failed");
        assert!(is_encrypted_payload(&encrypted));
        assert_eq!(&encrypted[0..2], b"BF");
        assert_eq!(encrypted[2], FORMAT_ENCRYPTED_COMPRESSED);

        let (decrypted, is_compressed) =
            decrypt_payload(&encrypted, &key).expect("decryption failed");
        assert!(is_compressed);
        assert_eq!(decrypted, data);
    }

    #[test]
    fn test_encrypt_decrypt_roundtrip_uncompressed() {
        let key = generate_key();
        let data = b"Raw uncompressed B-FAST bytes";

        let encrypted = encrypt_payload(data, &key, false).expect("encryption failed");
        assert_eq!(encrypted[2], FORMAT_ENCRYPTED_UNCOMPRESSED);

        let (decrypted, is_compressed) =
            decrypt_payload(&encrypted, &key).expect("decryption failed");
        assert!(!is_compressed);
        assert_eq!(decrypted, data);
    }

    #[test]
    fn test_tampering_fails_authentication() {
        let key = generate_key();
        let data = b"Sensitive Financial Ledger";
        let mut encrypted = encrypt_payload(data, &key, true).unwrap();

        // Tamper with one single bit in the ciphertext
        let last_idx = encrypted.len() - 1;
        encrypted[last_idx] ^= 0x01;

        let result = decrypt_payload(&encrypted, &key);
        assert!(matches!(result, Err(CryptoError::AuthenticationFailed)));
    }

    #[test]
    fn test_frame_encrypt_decrypt_roundtrip() {
        let key = generate_key();
        let frame_data = b"Streaming frame chunk content";

        let encrypted_frame =
            encrypt_frame_payload(frame_data, &key, true).expect("frame encryption failed");
        assert_eq!(
            encrypted_frame.len(),
            NONCE_SIZE + frame_data.len() + TAG_SIZE
        );

        let decrypted_frame =
            decrypt_frame_payload(&encrypted_frame, &key, 0x01).expect("frame decryption failed");
        assert_eq!(decrypted_frame, frame_data);
    }

    #[test]
    fn test_frame_tampering_fails() {
        let key = generate_key();
        let frame_data = b"Critical financial streaming tick";

        let mut encrypted_frame =
            encrypt_frame_payload(frame_data, &key, true).expect("frame encryption failed");
        let last_idx = encrypted_frame.len() - 1;
        encrypted_frame[last_idx] ^= 0xFF;

        let result = decrypt_frame_payload(&encrypted_frame, &key, 0x01);
        assert!(matches!(result, Err(CryptoError::AuthenticationFailed)));
    }

    #[test]
    fn test_wrong_key_fails_authentication() {
        let key1 = generate_key();
        let key2 = generate_key();
        let data = b"Confidential Record";
        let encrypted = encrypt_payload(data, &key1, true).unwrap();

        let result = decrypt_payload(&encrypted, &key2);
        assert!(matches!(result, Err(CryptoError::AuthenticationFailed)));
    }

    #[test]
    fn test_header_tampering_fails() {
        let key = generate_key();
        let data = b"Data with authenticated header";
        let mut encrypted = encrypt_payload(data, &key, true).unwrap();

        // Tamper with format byte
        encrypted[2] = FORMAT_ENCRYPTED_UNCOMPRESSED;

        let result = decrypt_payload(&encrypted, &key);
        assert!(matches!(result, Err(CryptoError::AuthenticationFailed)));
    }
}
