import { describe, it } from 'node:test';
import * as assert from 'node:assert';
import {
    BFastDecoder,
    BFastEncoder,
    BFastStreamDecoder,
    BFastStreamEncoder,
    BFastTable,
    BFastClientSessionManager,
    bfastFetch,
    bfastStreamFetch,
    generateKey,
    generateKeyPair,
    deriveSharedKey,
    encryptPayload,
    decryptPayload,
    isEncryptedPayload,
    AuthenticationError,
    FRAME_ENCRYPTED,
    KEY_EXCHANGE_HEADER,
    SESSION_HEADER,
} from '../index';
import {
    base64UrlDecode,
    base64UrlEncode,
    HANDSHAKE_ONLY_HEADER,
    sha256Pure,
    x25519PublicKey,
    x25519SharedSecret,
} from '../crypto';
import {
    configureBFastAuto,
    installBFastAuto,
    uninstallBFastAuto,
} from '../auto';
import {
    bfastFetchWorker,
    decodeInWorker,
    terminateSharedWorkerPool,
} from '../worker';

function hexToBytes(hex: string): Uint8Array {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) {
        out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
}

describe('B-FAST Encrypted Wire & Auto-E2EE', () => {
    it('should generate secure 32-byte keys', () => {
        const k1 = generateKey();
        const k2 = generateKey();
        assert.strictEqual(k1.length, 32);
        assert.strictEqual(k2.length, 32);
        assert.notDeepStrictEqual(k1, k2);
    });

    it('should match RFC 7748 X25519 and FIPS SHA-256 test vectors', () => {
        const alicePriv = hexToBytes('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
        const alicePubExpected = hexToBytes('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
        const bobPriv = hexToBytes('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb');
        const bobPubExpected = hexToBytes('de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f');
        const expectedShared = hexToBytes('4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742');

        assert.deepStrictEqual(x25519PublicKey(alicePriv), alicePubExpected);
        assert.deepStrictEqual(x25519PublicKey(bobPriv), bobPubExpected);
        assert.deepStrictEqual(x25519SharedSecret(alicePriv, bobPubExpected), expectedShared);
        assert.deepStrictEqual(x25519SharedSecret(bobPriv, alicePubExpected), expectedShared);

        const abcDigest = sha256Pure(new TextEncoder().encode('abc'));
        const expectedSha = hexToBytes('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
        assert.deepStrictEqual(abcDigest, expectedSha);
    });

    it('should encrypt and decrypt raw payloads with round-trip integrity', () => {
        const key = generateKey();
        const plaintext = new TextEncoder().encode('Confidential Financial Transaction #99281');

        const encrypted = encryptPayload(plaintext, key, true);
        assert.strictEqual(isEncryptedPayload(encrypted), true);
        assert.strictEqual(encrypted[0], 0x42);
        assert.strictEqual(encrypted[1], 0x46);
        assert.strictEqual(encrypted[2], 0x82);

        const { plaintext: decrypted, isCompressed } = decryptPayload(encrypted, key);
        assert.strictEqual(isCompressed, true);
        assert.deepStrictEqual(decrypted, plaintext);
    });

    it('should support both static and instance methods on BFastEncoder, BFastDecoder, and BFastStreamEncoder', () => {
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

        const encInstance = new BFastEncoder();
        const decInstance = new BFastDecoder();
        const ciphertext = encInstance.encode(sensitiveObject, { compress: true, key });
        assert.strictEqual(isEncryptedPayload(ciphertext), true);

        const decoded = decInstance.decode(ciphertext, { key });
        assert.deepStrictEqual(decoded, sensitiveObject);

        const streamEnc = new BFastStreamEncoder({ compress: true, key });
        const streamDec = new BFastStreamDecoder({ key });
        const frame = streamEnc.encodeFrame({ tick: 42 });
        assert.deepStrictEqual(streamDec.feed(frame), [{ tick: 42 }]);
    });

    it('should reject decryption when no key or wrong key is provided', () => {
        const key1 = generateKey();
        const key2 = generateKey();
        const ciphertext = BFastEncoder.encode({ secret: 'data' }, { key: key1 });

        assert.throws(
            () => BFastDecoder.decode(ciphertext),
            (err: any) => err instanceof AuthenticationError && err.message.includes('Payload is encrypted')
        );

        assert.throws(
            () => BFastDecoder.decode(ciphertext, { key: key2 }),
            (err: any) => err instanceof AuthenticationError
        );
    });

    it('should detect bit-tampering and header tampering', () => {
        const key = generateKey();
        const ciphertext1 = new Uint8Array(BFastEncoder.encode({ value: 1000 }, { key }));
        ciphertext1[ciphertext1.length - 1] ^= 0x01;
        assert.throws(() => BFastDecoder.decode(ciphertext1, { key }), AuthenticationError);

        const ciphertext2 = new Uint8Array(BFastEncoder.encode({ value: 1000 }, { key }));
        ciphertext2[2] ^= 0x01;
        assert.throws(() => BFastDecoder.decode(ciphertext2, { key }), AuthenticationError);
    });

    it('should stream encrypted frames and reject tampered frames', () => {
        const key = generateKey();
        const decoder = new BFastStreamDecoder({ key });

        const item1 = { tick: 1, symbol: 'BTC/USD', price: 95400.5 };
        const frame1 = BFastStreamEncoder.encodeFrame(item1, { compress: true, key });
        assert.strictEqual(frame1[4], FRAME_ENCRYPTED);
        assert.deepStrictEqual(decoder.feed(frame1), [item1]);

        const badFrame = new Uint8Array(BFastStreamEncoder.encodeFrame({ critical: 'signal' }, { key }));
        badFrame[badFrame.length - 2] ^= 0x55;
        assert.throws(() => decoder.feed(badFrame), AuthenticationError);
    });

    it('should negotiate 0-RTT Auto-E2EE and cached sessions in bfast-client/auto (GET & POST)', async () => {
        uninstallBFastAuto();
        const sessionMgr = new BFastClientSessionManager();
        const serverSessions = new Map<string, Uint8Array>();

        const mockScope: any = {
            fetch: async (_input: any, init?: RequestInit): Promise<Response> => {
                const reqHeaders = new Headers(init?.headers);
                const clientPubB64 = reqHeaders.get(KEY_EXCHANGE_HEADER);
                const reqSid = reqHeaders.get(SESSION_HEADER);
                const handshakeOnly = reqHeaders.get(HANDSHAKE_ONLY_HEADER) === '1';

                let activeKey: Uint8Array;
                const respHeaders = new Headers({
                    'Content-Type': 'application/x-bfast',
                });

                if (reqSid && serverSessions.has(reqSid)) {
                    activeKey = serverSessions.get(reqSid)!;
                    respHeaders.set(SESSION_HEADER, reqSid);
                } else {
                    assert.ok(clientPubB64, 'Expected client ephemeral public key header');
                    const { privateKey: sPriv, publicKey: sPub } = generateKeyPair();
                    activeKey = deriveSharedKey(sPriv, base64UrlDecode(clientPubB64!), false);
                    const newSid = base64UrlEncode(generateKey().subarray(0, 16));
                    serverSessions.set(newSid, activeKey);
                    respHeaders.set(KEY_EXCHANGE_HEADER, base64UrlEncode(sPub));
                    respHeaders.set(SESSION_HEADER, newSid);
                }

                if (handshakeOnly) {
                    return new Response(null, { status: 204, headers: respHeaders });
                }

                if (init?.method === 'POST' && init.body) {
                    const reqBytes =
                        init.body instanceof Uint8Array
                            ? init.body
                            : new Uint8Array(init.body as ArrayBuffer);
                    assert.strictEqual(isEncryptedPayload(reqBytes), true);
                    const reqDecoded = BFastDecoder.decode(reqBytes, { key: activeKey });
                    const out = BFastEncoder.encode({ received: reqDecoded }, { compress: true, key: activeKey });
                    return new Response(out as unknown as BodyInit, { status: 200, headers: respHeaders });
                }

                const out = BFastEncoder.encode(
                    { balance: 150000.25, currency: 'USD' },
                    { compress: true, key: activeKey }
                );
                return new Response(out as unknown as BodyInit, { status: 200, headers: respHeaders });
            },
        };

        installBFastAuto(mockScope, {
            encrypt: 'auto',
            encryptRequests: true,
            sessionManager: sessionMgr,
        });

        try {
            // 1. Cold 0-RTT GET
            const res1 = await mockScope.fetch('https://bank.internal/api/balance');
            const data1 = await res1.json();
            assert.deepStrictEqual(data1, { balance: 150000.25, currency: 'USD' });
            assert.strictEqual(serverSessions.size, 1);

            // 2. Cached session POST with automatic JSON request body encryption
            const res2 = await mockScope.fetch('https://bank.internal/api/transfer', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ to: 'ACC-2', amount: 500 }),
            });
            const data2 = await res2.json();
            assert.deepStrictEqual(data2, { received: { to: 'ACC-2', amount: 500 } });
            assert.strictEqual(serverSessions.size, 1); // Reused existing session!
        } finally {
            uninstallBFastAuto();
            configureBFastAuto({ encrypt: 'auto', encryptRequests: false, key: undefined });
        }
    });

    it('should support Auto-E2EE in bfastFetch, bfastStreamFetch, BFastTable, and Web Workers', async () => {
        const origFetch = globalThis.fetch;
        const sessionMgr = new BFastClientSessionManager();

        globalThis.fetch = async (input: any, init?: RequestInit): Promise<Response> => {
            const reqHeaders = new Headers(init?.headers);
            const clientPubB64 = reqHeaders.get(KEY_EXCHANGE_HEADER)!;
            const { privateKey: sPriv, publicKey: sPub } = generateKeyPair();
            const activeKey = deriveSharedKey(sPriv, base64UrlDecode(clientPubB64), false);
            const sid = base64UrlEncode(generateKey().subarray(0, 16));
            const url = String(input);

            if (url.endsWith('/stream')) {
                const f1 = BFastStreamEncoder.encodeFrame({ step: 1 }, { compress: true, key: activeKey });
                const f2 = BFastStreamEncoder.encodeFrame({ step: 2 }, { compress: true, key: activeKey });
                const eos = BFastStreamEncoder.getEosFrame();
                const stream = new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.enqueue(BFastStreamEncoder.getHandshake());
                        controller.enqueue(f1);
                        controller.enqueue(f2);
                        controller.enqueue(eos);
                        controller.close();
                    },
                });
                return new Response(stream, {
                    status: 200,
                    headers: {
                        'Content-Type': 'application/x-bfast-stream',
                        [KEY_EXCHANGE_HEADER]: base64UrlEncode(sPub),
                        [SESSION_HEADER]: sid,
                    },
                });
            }

            if (url.endsWith('/table')) {
                const rows = [
                    { id: 1, price: 10.5 },
                    { id: 2, price: 20.5 },
                ];
                const body = BFastEncoder.encode(rows, { compress: true, key: activeKey });
                return new Response(body as unknown as BodyInit, {
                    status: 200,
                    headers: {
                        'Content-Type': 'application/x-bfast',
                        [KEY_EXCHANGE_HEADER]: base64UrlEncode(sPub),
                        [SESSION_HEADER]: sid,
                    },
                });
            }

            const body = BFastEncoder.encode({ workerOk: true, count: 99 }, { compress: true, key: activeKey });
            return new Response(body as unknown as BodyInit, {
                status: 200,
                headers: {
                    'Content-Type': 'application/x-bfast',
                    [KEY_EXCHANGE_HEADER]: base64UrlEncode(sPub),
                    [SESSION_HEADER]: sid,
                },
            });
        };

        try {
            // 1. bfastFetch Auto-E2EE
            const fetched = await bfastFetch('https://app.local/data', {
                sessionManager: new BFastClientSessionManager(),
            });
            assert.deepStrictEqual(fetched, { workerOk: true, count: 99 });

            // 2. bfastStreamFetch Auto-E2EE
            const streamItems: any[] = [];
            for await (const item of bfastStreamFetch('https://app.local/stream', {
                sessionManager: new BFastClientSessionManager(),
            })) {
                streamItems.push(item);
            }
            assert.deepStrictEqual(streamItems, [{ step: 1 }, { step: 2 }]);

            // 3. BFastTable.fetch Auto-E2EE + BFastTable.from({ key })
            const table = await BFastTable.fetch('https://app.local/table', {
                sessionManager: sessionMgr,
            });
            assert.strictEqual(table.rowCount, 2);
            assert.deepStrictEqual(Array.from(table.getFloat64Array('price')), [10.5, 20.5]);
            table.free();

            // 4. bfastFetchWorker & decodeInWorker off-main-thread decryption + decoding
            const workerFetched = await bfastFetchWorker('https://app.local/worker', {
                sessionManager: new BFastClientSessionManager(),
            });
            assert.deepStrictEqual(workerFetched, { workerOk: true, count: 99 });

            const directKey = generateKey();
            const directEnc = BFastEncoder.encode({ offMainThread: 'decrypted' }, { compress: true, key: directKey });
            const workerDirect = await decodeInWorker(directEnc, { key: directKey });
            assert.deepStrictEqual(workerDirect, { offMainThread: 'decrypted' });
        } finally {
            globalThis.fetch = origFetch;
            terminateSharedWorkerPool();
        }
    });
});
