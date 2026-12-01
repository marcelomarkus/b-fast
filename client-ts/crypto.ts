export class AuthenticationError extends Error {
    constructor(message: string = 'Cryptographic authentication failed: invalid key or corrupted/tampered payload') {
        super(message);
        this.name = 'AuthenticationError';
    }
}

export const KEY_SIZE = 32;
export const NONCE_SIZE = 12;
export const TAG_SIZE = 16;
export const HEADER_SIZE = 4;
export const OVERHEAD_SIZE = HEADER_SIZE + NONCE_SIZE + TAG_SIZE; // 32 bytes

export const FORMAT_STANDARD_UNCOMPRESSED = 0x01;
export const FORMAT_STANDARD_COMPRESSED = 0x02;
export const FORMAT_ENCRYPTED_UNCOMPRESSED = 0x81;
export const FORMAT_ENCRYPTED_COMPRESSED = 0x82;
export const FLAG_ENCRYPTED = 0x80;
export const FRAME_ENCRYPTED = 0x03;

/**
 * Check if the given payload is an encrypted B-FAST payload.
 */
export function isEncryptedPayload(data: Uint8Array): boolean {
    return (
        data.length >= HEADER_SIZE &&
        data[0] === 0x42 && // 'B'
        data[1] === 0x46 && // 'F'
        (data[2] & FLAG_ENCRYPTED) !== 0
    );
}

/**
 * Generate a cryptographically secure 32-byte (256-bit) key.
 */
export function generateKey(): Uint8Array {
    const key = new Uint8Array(KEY_SIZE);
    if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.getRandomValues) {
        globalThis.crypto.getRandomValues(key);
    } else {
        // Fallback for Node.js environments without global crypto
        try {
            const nodeCrypto = require('crypto');
            const bytes = nodeCrypto.randomBytes(KEY_SIZE);
            key.set(bytes);
        } catch {
            throw new AuthenticationError('No secure random number generator available in this environment');
        }
    }
    return key;
}

// Check if Node.js native crypto is available for hardware acceleration
let nodeCrypto: any = undefined;
try {
    if (typeof process !== 'undefined' && process.versions && process.versions.node) {
        nodeCrypto = require('crypto');
    }
} catch {
    // Browser or edge environment
}

/**
 * Encrypt a B-FAST payload.
 *
 * Wire format:
 * [0..2]  b"BF"
 * [2]     Format byte: 0x82 (Compressed) or 0x81 (Uncompressed)
 * [3]     0x00 (Version)
 * [4..16] Nonce (12 bytes)
 * [16..]  Ciphertext + Tag (16 bytes)
 */
export function encryptPayload(
    plaintext: Uint8Array,
    key: Uint8Array,
    isCompressed: boolean = true
): Uint8Array {
    if (key.length !== KEY_SIZE) {
        throw new AuthenticationError(`Invalid key size: expected 32 bytes, got ${key.length}`);
    }

    const nonce = new Uint8Array(NONCE_SIZE);
    if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.getRandomValues) {
        globalThis.crypto.getRandomValues(nonce);
    } else if (nodeCrypto) {
        nonce.set(nodeCrypto.randomBytes(NONCE_SIZE));
    }

    const formatByte = isCompressed ? FORMAT_ENCRYPTED_COMPRESSED : FORMAT_ENCRYPTED_UNCOMPRESSED;
    const ad = new Uint8Array(HEADER_SIZE + NONCE_SIZE);
    ad[0] = 0x42; // 'B'
    ad[1] = 0x46; // 'F'
    ad[2] = formatByte;
    ad[3] = 0x00;
    ad.set(nonce, 4);

    let ciphertextAndTag: Uint8Array;

    if (nodeCrypto) {
        const cipher = nodeCrypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: TAG_SIZE });
        cipher.setAAD(ad);
        const ct = cipher.update(plaintext);
        cipher.final();
        const tag = cipher.getAuthTag();
        ciphertextAndTag = new Uint8Array(ct.length + tag.length);
        ciphertextAndTag.set(ct, 0);
        ciphertextAndTag.set(tag, ct.length);
    } else {
        ciphertextAndTag = chacha20Poly1305Encrypt(key, nonce, plaintext, ad);
    }

    const result = new Uint8Array(HEADER_SIZE + NONCE_SIZE + ciphertextAndTag.length);
    result.set(ad, 0);
    result.set(ciphertextAndTag, HEADER_SIZE + NONCE_SIZE);
    return result;
}

/**
 * Decrypt an encrypted B-FAST payload.
 * Returns { plaintext, isCompressed }.
 */
export function decryptPayload(
    encryptedData: Uint8Array,
    key: Uint8Array
): { plaintext: Uint8Array; isCompressed: boolean } {
    if (key.length !== KEY_SIZE) {
        throw new AuthenticationError(`Invalid key size: expected 32 bytes, got ${key.length}`);
    }

    if (encryptedData.length < OVERHEAD_SIZE) {
        throw new AuthenticationError(`Buffer too small for encrypted payload: ${encryptedData.length} bytes`);
    }

    if (encryptedData[0] !== 0x42 || encryptedData[1] !== 0x46) {
        throw new AuthenticationError('Invalid B-FAST magic header');
    }

    const formatByte = encryptedData[2];
    if ((formatByte & FLAG_ENCRYPTED) === 0) {
        throw new AuthenticationError('Payload is not encrypted');
    }
    const isCompressed = formatByte === FORMAT_ENCRYPTED_COMPRESSED;

    const nonce = encryptedData.subarray(HEADER_SIZE, HEADER_SIZE + NONCE_SIZE);
    const ad = encryptedData.subarray(0, HEADER_SIZE + NONCE_SIZE);
    const ciphertext = encryptedData.subarray(HEADER_SIZE + NONCE_SIZE, encryptedData.length - TAG_SIZE);
    const tag = encryptedData.subarray(encryptedData.length - TAG_SIZE);

    let plaintext: Uint8Array;

    if (nodeCrypto) {
        try {
            const decipher = nodeCrypto.createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: TAG_SIZE });
            decipher.setAAD(ad);
            decipher.setAuthTag(tag);
            const pt = decipher.update(ciphertext);
            const final = decipher.final();
            plaintext = new Uint8Array(pt.length + final.length);
            plaintext.set(pt, 0);
            plaintext.set(final, pt.length);
        } catch {
            throw new AuthenticationError('Cryptographic authentication failed: invalid key or corrupted/tampered payload');
        }
    } else {
        plaintext = chacha20Poly1305Decrypt(key, nonce, ciphertext, tag, ad);
    }

    return { plaintext, isCompressed };
}

/**
 * Encrypt a streaming frame payload.
 */
export function encryptFramePayload(
    plaintext: Uint8Array,
    key: Uint8Array,
    isCompressed: boolean
): Uint8Array {
    if (key.length !== KEY_SIZE) {
        throw new AuthenticationError(`Invalid key size: expected 32 bytes, got ${key.length}`);
    }

    const nonce = new Uint8Array(NONCE_SIZE);
    if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.getRandomValues) {
        globalThis.crypto.getRandomValues(nonce);
    } else if (nodeCrypto) {
        nonce.set(nodeCrypto.randomBytes(NONCE_SIZE));
    }

    const flags = isCompressed ? 0x01 : 0x00;
    const ad = new Uint8Array([FRAME_ENCRYPTED, flags]);

    let ciphertextAndTag: Uint8Array;

    if (nodeCrypto) {
        const cipher = nodeCrypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: TAG_SIZE });
        cipher.setAAD(ad);
        const ct = cipher.update(plaintext);
        cipher.final();
        const tag = cipher.getAuthTag();
        ciphertextAndTag = new Uint8Array(ct.length + tag.length);
        ciphertextAndTag.set(ct, 0);
        ciphertextAndTag.set(tag, ct.length);
    } else {
        ciphertextAndTag = chacha20Poly1305Encrypt(key, nonce, plaintext, ad);
    }

    const result = new Uint8Array(NONCE_SIZE + ciphertextAndTag.length);
    result.set(nonce, 0);
    result.set(ciphertextAndTag, NONCE_SIZE);
    return result;
}

/**
 * Decrypt a streaming frame payload.
 */
export function decryptFramePayload(
    framePayload: Uint8Array,
    key: Uint8Array,
    flags: number
): Uint8Array {
    if (key.length !== KEY_SIZE) {
        throw new AuthenticationError(`Invalid key size: expected 32 bytes, got ${key.length}`);
    }

    if (framePayload.length < NONCE_SIZE + TAG_SIZE) {
        throw new AuthenticationError(`Frame buffer too small: ${framePayload.length} bytes`);
    }

    const nonce = framePayload.subarray(0, NONCE_SIZE);
    const ciphertext = framePayload.subarray(NONCE_SIZE, framePayload.length - TAG_SIZE);
    const tag = framePayload.subarray(framePayload.length - TAG_SIZE);
    const ad = new Uint8Array([FRAME_ENCRYPTED, flags]);

    if (nodeCrypto) {
        try {
            const decipher = nodeCrypto.createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: TAG_SIZE });
            decipher.setAAD(ad);
            decipher.setAuthTag(tag);
            const pt = decipher.update(ciphertext);
            const final = decipher.final();
            const out = new Uint8Array(pt.length + final.length);
            out.set(pt, 0);
            out.set(final, pt.length);
            return out;
        } catch {
            throw new AuthenticationError('Frame authentication failed (tampering or invalid key)');
        }
    } else {
        return chacha20Poly1305Decrypt(key, nonce, ciphertext, tag, ad);
    }
}

// ============================================================================
// Pure TypeScript Authenticated AEAD Engine (Zero-Dependency Fallback)
// ============================================================================

function chacha20Block(key: Uint8Array, counter: number, nonce: Uint8Array): Uint32Array {
    const state = new Uint32Array(16);
    // Constants: "expand 32-byte k"
    state[0] = 0x61707865;
    state[1] = 0x3320646e;
    state[2] = 0x79622d32;
    state[3] = 0x6b206574;

    const keyView = new DataView(key.buffer, key.byteOffset, 32);
    for (let i = 0; i < 8; i++) {
        state[4 + i] = keyView.getUint32(i * 4, true);
    }

    state[12] = counter >>> 0;
    const nonceView = new DataView(nonce.buffer, nonce.byteOffset, 12);
    state[13] = nonceView.getUint32(0, true);
    state[14] = nonceView.getUint32(4, true);
    state[15] = nonceView.getUint32(8, true);

    const working = new Uint32Array(state);

    const QR = (a: number, b: number, c: number, d: number) => {
        working[a] = (working[a] + working[b]) >>> 0;
        working[d] ^= working[a];
        working[d] = ((working[d] << 16) | (working[d] >>> 16)) >>> 0;

        working[c] = (working[c] + working[d]) >>> 0;
        working[b] ^= working[c];
        working[b] = ((working[b] << 12) | (working[b] >>> 20)) >>> 0;

        working[a] = (working[a] + working[b]) >>> 0;
        working[d] ^= working[a];
        working[d] = ((working[d] << 8) | (working[d] >>> 24)) >>> 0;

        working[c] = (working[c] + working[d]) >>> 0;
        working[b] ^= working[c];
        working[b] = ((working[b] << 7) | (working[b] >>> 25)) >>> 0;
    };

    for (let i = 0; i < 10; i++) {
        // Column rounds
        QR(0, 4, 8, 12);
        QR(1, 5, 9, 13);
        QR(2, 6, 10, 14);
        QR(3, 7, 11, 15);
        // Diagonal rounds
        QR(0, 5, 10, 15);
        QR(1, 6, 11, 12);
        QR(2, 7, 8, 13);
        QR(3, 4, 9, 14);
    }

    for (let i = 0; i < 16; i++) {
        working[i] = (working[i] + state[i]) >>> 0;
    }
    return working;
}

function chacha20Process(key: Uint8Array, nonce: Uint8Array, counter: number, input: Uint8Array): Uint8Array {
    const out = new Uint8Array(input.length);
    const blockCount = Math.ceil(input.length / 64);
    const blockBytes = new Uint8Array(64);
    const blockView = new DataView(blockBytes.buffer);

    for (let b = 0; b < blockCount; b++) {
        const keyStream = chacha20Block(key, counter + b, nonce);
        for (let i = 0; i < 16; i++) {
            blockView.setUint32(i * 4, keyStream[i], true);
        }

        const start = b * 64;
        const end = Math.min(start + 64, input.length);
        for (let i = start; i < end; i++) {
            out[i] = input[i] ^ blockBytes[i - start];
        }
    }
    return out;
}

function poly1305Tag(key: Uint8Array, nonce: Uint8Array, ciphertext: Uint8Array, ad: Uint8Array): Uint8Array {
    // Generate one-time authentication key from block 0
    const block0 = chacha20Block(key, 0, nonce);
    const otk = new Uint8Array(32);
    const otkView = new DataView(otk.buffer);
    for (let i = 0; i < 8; i++) {
        otkView.setUint32(i * 4, block0[i], true);
    }

    // r clamp: r &= 0x0ffffffc0ffffffc0ffffffc0fffffff
    const rBytes = new Uint8Array(16);
    rBytes.set(otk.subarray(0, 16));
    rBytes[3] &= 15;
    rBytes[7] &= 15;
    rBytes[11] &= 15;
    rBytes[15] &= 15;
    rBytes[4] &= 252;
    rBytes[8] &= 252;
    rBytes[12] &= 252;

    const toBigIntLE = (b: Uint8Array): bigint => {
        let n = 0n;
        for (let i = b.length - 1; i >= 0; i--) {
            n = (n << 8n) | BigInt(b[i]);
        }
        return n;
    };

    const r = toBigIntLE(rBytes);
    const s = toBigIntLE(otk.subarray(16, 32));
    const p = (1n << 130n) - 5n;

    let acc = 0n;

    const processChunks = (data: Uint8Array) => {
        for (let i = 0; i < data.length; i += 16) {
            const chunk = data.subarray(i, Math.min(i + 16, data.length));
            const n = toBigIntLE(chunk);
            const val = n | (1n << BigInt(chunk.length * 8));
            acc = ((acc + val) * r) % p;
        }
    };

    // 1. Process AD (padded to 16-byte boundary)
    processChunks(ad);
    // 2. Process Ciphertext (padded to 16-byte boundary)
    processChunks(ciphertext);

    // 3. Process lengths (ad.len 8B + ciphertext.len 8B)
    const lenBuf = new Uint8Array(16);
    const lenView = new DataView(lenBuf.buffer);
    lenView.setBigUint64(0, BigInt(ad.length), true);
    lenView.setBigUint64(8, BigInt(ciphertext.length), true);
    processChunks(lenBuf);

    acc = (acc + s) & ((1n << 128n) - 1n);

    const tag = new Uint8Array(16);
    let tmp = acc;
    for (let i = 0; i < 16; i++) {
        tag[i] = Number(tmp & 0xffn);
        tmp >>= 8n;
    }
    return tag;
}

function chacha20Poly1305Encrypt(
    key: Uint8Array,
    nonce: Uint8Array,
    plaintext: Uint8Array,
    ad: Uint8Array
): Uint8Array {
    const ciphertext = chacha20Process(key, nonce, 1, plaintext);
    const tag = poly1305Tag(key, nonce, ciphertext, ad);

    const out = new Uint8Array(ciphertext.length + TAG_SIZE);
    out.set(ciphertext, 0);
    out.set(tag, ciphertext.length);
    return out;
}

function chacha20Poly1305Decrypt(
    key: Uint8Array,
    nonce: Uint8Array,
    ciphertext: Uint8Array,
    expectedTag: Uint8Array,
    ad: Uint8Array
): Uint8Array {
    const computedTag = poly1305Tag(key, nonce, ciphertext, ad);

    // Constant-time tag comparison
    let diff = 0;
    for (let i = 0; i < TAG_SIZE; i++) {
        diff |= computedTag[i] ^ expectedTag[i];
    }
    if (diff !== 0) {
        throw new AuthenticationError('Cryptographic authentication failed: invalid key or corrupted/tampered payload');
    }

    return chacha20Process(key, nonce, 1, ciphertext);
}
