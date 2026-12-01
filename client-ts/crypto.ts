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

// ============================================================================
// Ephemeral Key Exchange & Client Session Negotiation
// ============================================================================

export const KEY_EXCHANGE_HEADER = 'x-bfast-key-exchange';
export const SESSION_HEADER = 'x-bfast-session';
export const HANDSHAKE_ONLY_HEADER = 'x-bfast-handshake-only';

const P25519 = (1n << 255n) - 19n;
const A24 = 121665n;
const BASEPOINT_9 = new Uint8Array(32);
BASEPOINT_9[0] = 9;

function modP(n: bigint): bigint {
    const r = n % P25519;
    return r < 0n ? r + P25519 : r;
}

function powModP(base: bigint, exp: bigint): bigint {
    let result = 1n;
    let b = modP(base);
    let e = exp;
    while (e > 0n) {
        if ((e & 1n) === 1n) {
            result = modP(result * b);
        }
        b = modP(b * b);
        e >>= 1n;
    }
    return result;
}

function decodeUCoordinate(u: Uint8Array): bigint {
    let n = 0n;
    for (let i = 31; i >= 0; i--) {
        const byte = i === 31 ? u[31] & 127 : u[i];
        n = (n << 8n) | BigInt(byte);
    }
    return modP(n);
}

function decodeScalar25519(k: Uint8Array): bigint {
    let n = 0n;
    for (let i = 31; i >= 0; i--) {
        let byte = k[i];
        if (i === 0) byte &= 248;
        else if (i === 31) byte = (byte & 127) | 64;
        n = (n << 8n) | BigInt(byte);
    }
    return n;
}

function encodeUCoordinate(val: bigint): Uint8Array {
    let v = modP(val);
    const out = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
        out[i] = Number(v & 0xffn);
        v >>= 8n;
    }
    return out;
}

export function x25519Raw(scalar: Uint8Array, point: Uint8Array): Uint8Array {
    if (scalar.length !== 32 || point.length !== 32) {
        throw new AuthenticationError('Invalid key size for key exchange');
    }
    const k = decodeScalar25519(scalar);
    const x1 = decodeUCoordinate(point);

    let x2 = 1n;
    let z2 = 0n;
    let x3 = x1;
    let z3 = 1n;
    let swap = 0n;

    for (let t = 254n; t >= 0n; t--) {
        const kt = (k >> t) & 1n;
        swap ^= kt;
        if (swap === 1n) {
            const tx = x2;
            x2 = x3;
            x3 = tx;
            const tz = z2;
            z2 = z3;
            z3 = tz;
        }
        swap = kt;

        const A = modP(x2 + z2);
        const AA = modP(A * A);
        const B = modP(x2 - z2);
        const BB = modP(B * B);
        const E = modP(AA - BB);
        const C = modP(x3 + z3);
        const D = modP(x3 - z3);
        const DA = modP(D * A);
        const CB = modP(C * B);

        const sum = modP(DA + CB);
        x3 = modP(sum * sum);
        const diff = modP(DA - CB);
        z3 = modP(x1 * modP(diff * diff));
        x2 = modP(AA * BB);
        z2 = modP(E * modP(AA + modP(A24 * E)));
    }

    if (swap === 1n) {
        const tx = x2;
        x2 = x3;
        x3 = tx;
        const tz = z2;
        z2 = z3;
        z3 = tz;
    }

    const inv = powModP(z2, P25519 - 2n);
    return encodeUCoordinate(modP(x2 * inv));
}

export function x25519PublicKey(privateKey: Uint8Array): Uint8Array {
    return x25519Raw(privateKey, BASEPOINT_9);
}

/**
 * Generate an ephemeral { privateKey, publicKey } pair for session negotiation.
 */
export function generateKeyPair(): { privateKey: Uint8Array; publicKey: Uint8Array } {
    const privateKey = generateKey();
    privateKey[0] &= 248;
    privateKey[31] = (privateKey[31] & 127) | 64;
    const publicKey = x25519PublicKey(privateKey);
    return { privateKey, publicKey };
}

export function x25519SharedSecret(privateKey: Uint8Array, peerPublicKey: Uint8Array): Uint8Array {
    const shared = x25519Raw(privateKey, peerPublicKey);
    let acc = 0;
    for (let i = 0; i < 32; i++) {
        acc |= shared[i];
    }
    if (acc === 0) {
        throw new AuthenticationError('Invalid or low-order ephemeral public key');
    }
    return shared;
}

const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Pure(data: Uint8Array): Uint8Array {
    const h = new Uint32Array([
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ]);

    const bitLen = BigInt(data.length) * 8n;
    const padLen = Math.ceil((data.length + 9) / 64) * 64;
    const padded = new Uint8Array(padLen);
    padded.set(data, 0);
    padded[data.length] = 0x80;
    const padView = new DataView(padded.buffer);
    padView.setBigUint64(padLen - 8, bitLen, false);

    const w = new Uint32Array(64);
    const rotr = (x: number, n: number) => ((x >>> n) | (x << (32 - n))) >>> 0;

    for (let offset = 0; offset < padLen; offset += 64) {
        for (let i = 0; i < 16; i++) {
            w[i] = padView.getUint32(offset + i * 4, false);
        }
        for (let i = 16; i < 64; i++) {
            const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
            const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }

        let a = h[0], b = h[1], c = h[2], d = h[3];
        let e = h[4], f = h[5], g = h[6], hh = h[7];

        for (let i = 0; i < 64; i++) {
            const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
            const ch = ((e & f) ^ ((~e) & g)) >>> 0;
            const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
            const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
            const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
            const temp2 = (S0 + maj) >>> 0;

            hh = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }

        h[0] = (h[0] + a) >>> 0;
        h[1] = (h[1] + b) >>> 0;
        h[2] = (h[2] + c) >>> 0;
        h[3] = (h[3] + d) >>> 0;
        h[4] = (h[4] + e) >>> 0;
        h[5] = (h[5] + f) >>> 0;
        h[6] = (h[6] + g) >>> 0;
        h[7] = (h[7] + hh) >>> 0;
    }

    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) {
        outView.setUint32(i * 4, h[i], false);
    }
    return out;
}

export function sha256(data: Uint8Array): Uint8Array {
    if (nodeCrypto) {
        const digest = nodeCrypto.createHash('sha256').update(data).digest();
        return new Uint8Array(digest.buffer, digest.byteOffset, digest.byteLength);
    }
    return sha256Pure(data);
}

const DOMAIN_LABEL = new TextEncoder().encode('BFAST-AUTO-E2EE-V1');

export function deriveSessionKey(
    sharedSecret: Uint8Array,
    clientPub: Uint8Array,
    serverPub: Uint8Array
): Uint8Array {
    const input = new Uint8Array(18 + 32 + 32 + 32);
    input.set(DOMAIN_LABEL, 0);
    input.set(sharedSecret, 18);
    input.set(clientPub, 50);
    input.set(serverPub, 82);
    return sha256(input);
}

/**
 * Derive a 32-byte symmetric key from a private key and peer public key.
 */
export function deriveSharedKey(
    privateKey: Uint8Array,
    peerPublicKey: Uint8Array,
    isInitiator: boolean = true
): Uint8Array {
    const myPub = x25519PublicKey(privateKey);
    const shared = x25519SharedSecret(privateKey, peerPublicKey);
    return isInitiator
        ? deriveSessionKey(shared, myPub, peerPublicKey)
        : deriveSessionKey(shared, peerPublicKey, myPub);
}

const B64URL_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function base64UrlEncode(data: Uint8Array): string {
    let out = '';
    let i = 0;
    while (i + 3 <= data.length) {
        const n = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
        out +=
            B64URL_CHARS[(n >>> 18) & 63] +
            B64URL_CHARS[(n >>> 12) & 63] +
            B64URL_CHARS[(n >>> 6) & 63] +
            B64URL_CHARS[n & 63];
        i += 3;
    }
    const rem = data.length - i;
    if (rem === 1) {
        const n = data[i] << 16;
        out += B64URL_CHARS[(n >>> 18) & 63] + B64URL_CHARS[(n >>> 12) & 63];
    } else if (rem === 2) {
        const n = (data[i] << 16) | (data[i + 1] << 8);
        out +=
            B64URL_CHARS[(n >>> 18) & 63] +
            B64URL_CHARS[(n >>> 12) & 63] +
            B64URL_CHARS[(n >>> 6) & 63];
    }
    return out;
}

function b64UrlCharVal(code: number): number {
    if (code >= 65 && code <= 90) return code - 65;
    if (code >= 97 && code <= 122) return code - 97 + 26;
    if (code >= 48 && code <= 57) return code - 48 + 52;
    if (code === 45 || code === 43) return 62;
    if (code === 95 || code === 47) return 63;
    return -1;
}

export function base64UrlDecode(input: string): Uint8Array {
    const str = input.trim().replace(/=+$/, '');
    if (str.length % 4 === 1) {
        throw new AuthenticationError('Invalid key exchange header encoding');
    }
    const outLen = Math.floor((str.length * 3) / 4);
    const out = new Uint8Array(outLen);
    let outIdx = 0;
    let i = 0;
    while (i + 4 <= str.length) {
        const v0 = b64UrlCharVal(str.charCodeAt(i));
        const v1 = b64UrlCharVal(str.charCodeAt(i + 1));
        const v2 = b64UrlCharVal(str.charCodeAt(i + 2));
        const v3 = b64UrlCharVal(str.charCodeAt(i + 3));
        if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
            throw new AuthenticationError('Invalid key exchange header encoding');
        }
        const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
        out[outIdx++] = (n >>> 16) & 0xff;
        out[outIdx++] = (n >>> 8) & 0xff;
        out[outIdx++] = n & 0xff;
        i += 4;
    }
    const rem = str.length - i;
    if (rem === 2) {
        const v0 = b64UrlCharVal(str.charCodeAt(i));
        const v1 = b64UrlCharVal(str.charCodeAt(i + 1));
        if (v0 < 0 || v1 < 0) throw new AuthenticationError('Invalid key exchange header encoding');
        const n = (v0 << 18) | (v1 << 12);
        out[outIdx++] = (n >>> 16) & 0xff;
    } else if (rem === 3) {
        const v0 = b64UrlCharVal(str.charCodeAt(i));
        const v1 = b64UrlCharVal(str.charCodeAt(i + 1));
        const v2 = b64UrlCharVal(str.charCodeAt(i + 2));
        if (v0 < 0 || v1 < 0 || v2 < 0) {
            throw new AuthenticationError('Invalid key exchange header encoding');
        }
        const n = (v0 << 18) | (v1 << 12) | (v2 << 6);
        out[outIdx++] = (n >>> 16) & 0xff;
        out[outIdx++] = (n >>> 8) & 0xff;
    }
    return out;
}

export interface HandshakeRequestContext {
    originKey: string;
    clientPrivateKey: Uint8Array;
    cachedKey?: Uint8Array;
    cachedSessionId?: string;
}

interface CachedClientSession {
    sessionId: string;
    key: Uint8Array;
}

/**
 * Client-side ephemeral session manager for automatic 0-RTT E2EE negotiation.
 */
export class BFastClientSessionManager {
    private sessions = new Map<string, CachedClientSession>();
    private keypair: { privateKey: Uint8Array; publicKey: Uint8Array; pubB64: string } | null = null;

    private getEphemeralKeypair() {
        if (!this.keypair) {
            const kp = generateKeyPair();
            this.keypair = {
                privateKey: kp.privateKey,
                publicKey: kp.publicKey,
                pubB64: base64UrlEncode(kp.publicKey),
            };
        }
        return this.keypair;
    }

    static resolveOriginKey(input: any): string {
        try {
            if (typeof input === 'string') {
                if (input.startsWith('http://') || input.startsWith('https://')) {
                    return new URL(input).origin;
                }
                if (typeof location !== 'undefined' && location.origin) {
                    return location.origin;
                }
                return 'default';
            }
            if (typeof URL !== 'undefined' && input instanceof URL) {
                return input.origin;
            }
            if (typeof Request !== 'undefined' && input instanceof Request && input.url) {
                return BFastClientSessionManager.resolveOriginKey(input.url);
            }
        } catch {
            // Fallback
        }
        return 'default';
    }

    attachHandshakeHeaders(headers: Headers, input: any): HandshakeRequestContext {
        const originKey = BFastClientSessionManager.resolveOriginKey(input);
        const kp = this.getEphemeralKeypair();
        const cached = this.sessions.get(originKey);

        if (!headers.has(KEY_EXCHANGE_HEADER)) {
            headers.set(KEY_EXCHANGE_HEADER, kp.pubB64);
        }
        if (cached && !headers.has(SESSION_HEADER)) {
            headers.set(SESSION_HEADER, cached.sessionId);
        }

        return {
            originKey,
            clientPrivateKey: kp.privateKey,
            cachedKey: cached?.key,
            cachedSessionId: cached?.sessionId,
        };
    }

    resolveResponseKey(
        response: Response,
        ctx: HandshakeRequestContext,
        explicitKey?: Uint8Array | ArrayBuffer
    ): Uint8Array | undefined {
        if (explicitKey) {
            return explicitKey instanceof Uint8Array ? explicitKey : new Uint8Array(explicitKey);
        }

        const serverPubB64 = response.headers.get(KEY_EXCHANGE_HEADER);
        const respSid = response.headers.get(SESSION_HEADER);

        if (serverPubB64) {
            const serverPub = base64UrlDecode(serverPubB64);
            const derivedKey = deriveSharedKey(ctx.clientPrivateKey, serverPub, true);
            if (respSid) {
                this.sessions.set(ctx.originKey, {
                    sessionId: respSid,
                    key: derivedKey,
                });
            }
            return derivedKey;
        }

        if (respSid) {
            const cached = this.sessions.get(ctx.originKey);
            if (cached && cached.sessionId === respSid) {
                return cached.key;
            }
        }

        return ctx.cachedKey;
    }

    getCachedSession(input: any): CachedClientSession | undefined {
        const originKey = BFastClientSessionManager.resolveOriginKey(input);
        return this.sessions.get(originKey);
    }

    async ensureSessionKey(
        input: RequestInfo | URL,
        fetchFn: typeof fetch = fetch,
        baseHeaders?: HeadersInit
    ): Promise<CachedClientSession> {
        const existing = this.getCachedSession(input);
        if (existing) {
            return existing;
        }

        const headers = new Headers(baseHeaders);
        headers.set(HANDSHAKE_ONLY_HEADER, '1');
        headers.set('Accept', 'application/x-bfast, */*');
        const ctx = this.attachHandshakeHeaders(headers, input);

        const url =
            typeof Request !== 'undefined' && input instanceof Request ? input.url : input;
        const resp = await fetchFn(url, {
            method: 'HEAD',
            headers,
        });

        const key = this.resolveResponseKey(resp, ctx);
        const sid = resp.headers.get(SESSION_HEADER);
        if (!key || !sid) {
            throw new AuthenticationError(
                'Server did not complete automatic E2EE handshake for encrypted request body'
            );
        }
        return { sessionId: sid, key };
    }

    clear(): void {
        this.sessions.clear();
        this.keypair = null;
    }
}

export const defaultClientSessionManager = new BFastClientSessionManager();
