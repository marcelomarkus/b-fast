use chacha20poly1305::aead::{Aead, Generate, KeyInit};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use std::fmt;

pub const KEY_SIZE: usize = 32;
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

#[cfg(test)]
mod tests {
    use super::*;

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
