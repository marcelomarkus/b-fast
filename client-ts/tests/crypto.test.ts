import { describe, it } from 'node:test';
import * as assert from 'node:assert';
import {
    BFastDecoder,
    BFastEncoder,
    BFastStreamDecoder,
    BFastStreamEncoder,
    generateKey,
    encryptPayload,
    decryptPayload,
    isEncryptedPayload,
    AuthenticationError,
    FRAME_ENCRYPTED,
} from '../index';

describe('B-FAST Encrypted Wire (ChaCha20-Poly1305 AEAD)', () => {
    it('should generate secure 32-byte keys', () => {
        const k1 = generateKey();
        const k2 = generateKey();
        assert.strictEqual(k1.length, 32);
        assert.strictEqual(k2.length, 32);
        assert.notDeepStrictEqual(k1, k2);
    });

    it('should encrypt and decrypt raw payloads with round-trip integrity', () => {
        const key = generateKey();
        const plaintext = new TextEncoder().encode('Confidential Financial Transaction #99281');

        const encrypted = encryptPayload(plaintext, key, true);
        assert.strictEqual(isEncryptedPayload(encrypted), true);
        assert.strictEqual(encrypted[0], 0x42);
        assert.strictEqual(encrypted[1], 0x46);
        assert.strictEqual(encrypted[2], 0x82); // Encrypted + Compressed

        const { plaintext: decrypted, isCompressed } = decryptPayload(encrypted, key);
        assert.strictEqual(isCompressed, true);
        assert.deepStrictEqual(decrypted, plaintext);
    });

    it('should encrypt and decrypt full JavaScript objects using BFastEncoder and BFastDecoder', () => {
        const key = generateKey();
        const sensitiveObject = {
            tenantId: 'tenant_enterprise_01',
            accountNumber: '9982-1234-8888',
            balance: 542000.75,
            isVip: true,
            records: [
                { id: 1, amount: 5000 },
                { id: 2, amount: 12000 },
            ],
        };

        const ciphertext = BFastEncoder.encode(sensitiveObject, { compress: true, key });
        assert.strictEqual(isEncryptedPayload(ciphertext), true);

        const decoded = BFastDecoder.decode(ciphertext, { key });
        assert.deepStrictEqual(decoded, sensitiveObject);
    });

    it('should reject decryption when no key is provided', () => {
        const key = generateKey();
        const ciphertext = BFastEncoder.encode({ secret: 'data' }, { key });

        assert.throws(
            () => {
                BFastDecoder.decode(ciphertext);
            },
            (err: any) => {
                return err instanceof AuthenticationError && err.message.includes('Payload is encrypted');
            }
        );
    });

    it('should reject decryption when the wrong key is provided', () => {
        const key1 = generateKey();
        const key2 = generateKey();
        const ciphertext = BFastEncoder.encode({ secret: 'data' }, { key: key1 });

        assert.throws(
            () => {
                BFastDecoder.decode(ciphertext, { key: key2 });
            },
            (err: any) => {
                return err instanceof AuthenticationError;
            }
        );
    });

    it('should detect bit-tampering and fail authentication (Poly1305 anti-tampering)', () => {
        const key = generateKey();
        const ciphertext = new Uint8Array(BFastEncoder.encode({ value: 1000 }, { key }));

        // Tamper with the last byte (part of Poly1305 MAC tag)
        ciphertext[ciphertext.length - 1] ^= 0x01;

        assert.throws(
            () => {
                BFastDecoder.decode(ciphertext, { key });
            },
            (err: any) => {
                return err instanceof AuthenticationError;
            }
        );
    });

    it('should detect header format byte tampering', () => {
        const key = generateKey();
        const ciphertext = new Uint8Array(BFastEncoder.encode({ value: 1000 }, { key }));

        // Flip format byte
        ciphertext[2] ^= 0x01;

        assert.throws(
            () => {
                BFastDecoder.decode(ciphertext, { key });
            },
            (err: any) => {
                return err instanceof AuthenticationError;
            }
        );
    });

    it('should stream encrypted frames and decode transparently', () => {
        const key = generateKey();
        const decoder = new BFastStreamDecoder({ key });

        const item1 = { tick: 1, symbol: 'BTC/USD', price: 95400.5 };
        const item2 = { tick: 2, symbol: 'BTC/USD', price: 95420.0 };

        const frame1 = BFastStreamEncoder.encodeFrame(item1, { compress: true, key });
        const frame2 = BFastStreamEncoder.encodeFrame(item2, { compress: true, key });

        assert.strictEqual(frame1[4], FRAME_ENCRYPTED);
        assert.strictEqual(frame2[4], FRAME_ENCRYPTED);

        const decoded1 = decoder.feed(frame1);
        assert.deepStrictEqual(decoded1, [item1]);

        const decoded2 = decoder.feed(frame2);
        assert.deepStrictEqual(decoded2, [item2]);
    });

    it('should reject tampered streaming frames', () => {
        const key = generateKey();
        const decoder = new BFastStreamDecoder({ key });

        const frame = new Uint8Array(BFastStreamEncoder.encodeFrame({ critical: 'signal' }, { key }));
        frame[frame.length - 2] ^= 0x55; // Tamper with ciphertext

        assert.throws(
            () => {
                decoder.feed(frame);
            },
            (err: any) => {
                return err instanceof AuthenticationError;
            }
        );
    });
});
