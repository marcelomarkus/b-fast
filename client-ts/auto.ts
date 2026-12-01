import { BFastDecoder, BFastEncoder } from './index';
import {
    BFastClientSessionManager,
    defaultClientSessionManager,
    HandshakeRequestContext,
    isEncryptedPayload,
    SESSION_HEADER,
} from './crypto';

/**
 * Event detail emitted when a B-FAST response is intercepted and decoded.
 */
export interface BFastResponseEventDetail {
    url: string;
    status: number;
    contentLength?: number;
    originalLength?: number;
    encrypted?: boolean;
    durationMs: number;
    timestamp: number;
}

export interface BFastAutoOptions {
    /**
     * Explicit 32-byte key for encrypting/decrypting payloads across intercepted fetch calls.
     */
    key?: Uint8Array | ArrayBuffer;
    /**
     * Automatic E2EE mode ('auto' by default, enabling 0-RTT negotiation when supported by the server).
     * Set to false to disable attaching key-exchange headers.
     */
    encrypt?: boolean | 'auto';
    /**
     * Automatically encode and encrypt outgoing JSON request bodies (POST/PUT/PATCH).
     */
    encryptRequests?: boolean;
    /**
     * Compress outgoing B-FAST request bodies when encryptRequests is enabled (default: true).
     */
    compressRequests?: boolean;
    /**
     * Custom session manager instance.
     */
    sessionManager?: BFastClientSessionManager;
}

export type BFastResponseListener = (detail: BFastResponseEventDetail) => void;

const listeners = new Set<BFastResponseListener>();

/**
 * Register a listener for B-FAST response metrics.
 * Returns an unsubscribe function.
 */
export function onBFastResponse(callback: BFastResponseListener): () => void {
    listeners.add(callback);
    return () => {
        listeners.delete(callback);
    };
}

interface GlobalScope {
    fetch?: typeof fetch;
    [key: string]: any;
}

let originalFetchRef: typeof fetch | null = null;
let currentScope: GlobalScope | null = null;
let autoConfig: BFastAutoOptions = {
    encrypt: 'auto',
    encryptRequests: false,
    compressRequests: true,
};

/**
 * Update global configuration for `bfast-client/auto` (e.g. setting an explicit `key` or `encryptRequests: true`).
 */
export function configureBFastAuto(options: BFastAutoOptions): void {
    autoConfig = {
        ...autoConfig,
        ...options,
    };
}

function patchResponseIfBFast(
    response: Response,
    input: RequestInfo | URL,
    handshakeCtx?: HandshakeRequestContext
): Response {
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/x-bfast') && !contentType.includes('application/vnd.bfast')) {
        return response;
    }

    Object.defineProperty(response, 'isBFast', {
        value: true,
        writable: true,
        configurable: true,
        enumerable: true,
    });

    let cachedParsed: any = undefined;
    let hasParsed = false;
    const originalClone = response.clone.bind(response);

    const sessionMgr = autoConfig.sessionManager || defaultClientSessionManager;
    const resolvedKey = handshakeCtx
        ? sessionMgr.resolveResponseKey(response, handshakeCtx, autoConfig.key)
        : autoConfig.key
          ? autoConfig.key instanceof Uint8Array
              ? autoConfig.key
              : new Uint8Array(autoConfig.key)
          : undefined;

    response.json = async function <T = any>(): Promise<T> {
        if (hasParsed) {
            return cachedParsed as T;
        }

        const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const buffer = await response.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const wasEncrypted = isEncryptedPayload(bytes);

        cachedParsed = BFastDecoder.decode<T>(bytes, {
            key: wasEncrypted ? resolvedKey : undefined,
        });
        hasParsed = true;

        const endTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const durationMs = Math.round((endTime - startTime) * 100) / 100;

        const origHeader = response.headers.get('x-bfast-original-length');
        const originalLength = origHeader ? Number(origHeader) : undefined;
        const clHeader = response.headers.get('content-length');
        const contentLength = clHeader ? Number(clHeader) : buffer.byteLength;

        let url = '';
        try {
            if (response.url) {
                url = response.url;
            } else if (typeof input === 'string') {
                url = input;
            } else if (typeof URL !== 'undefined' && input instanceof URL) {
                url = input.href;
            } else if (typeof Request !== 'undefined' && input instanceof Request) {
                url = input.url;
            }
        } catch {
            url = String(input);
        }

        const detail: BFastResponseEventDetail = {
            url,
            status: response.status,
            contentLength,
            originalLength,
            encrypted: wasEncrypted,
            durationMs,
            timestamp: Date.now(),
        };

        for (const listener of listeners) {
            try {
                listener(detail);
            } catch {
                // Ignore listener errors
            }
        }

        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            try {
                window.dispatchEvent(new CustomEvent('bfast:response', { detail }));
            } catch {
                // Ignore CustomEvent errors
            }
        }

        return cachedParsed as T;
    };

    response.clone = function (): Response {
        const cloned = originalClone();
        return patchResponseIfBFast(cloned, input, handshakeCtx);
    };

    return response;
}

/**
 * Check if the transparent B-FAST fetch monkeypatch is currently active.
 */
export function isBFastAutoInstalled(): boolean {
    return originalFetchRef !== null;
}

function isOptionsObject(val: any): val is BFastAutoOptions {
    return (
        val !== null &&
        typeof val === 'object' &&
        typeof val.fetch !== 'function' &&
        ('key' in val ||
            'encrypt' in val ||
            'encryptRequests' in val ||
            'compressRequests' in val ||
            'sessionManager' in val)
    );
}

/**
 * Install transparent B-FAST fetch acceleration (and optional/auto E2EE).
 */
export function installBFastAuto(
    targetOrOptions?: GlobalScope | BFastAutoOptions,
    maybeOptions?: BFastAutoOptions
): void {
    let target: GlobalScope | undefined;
    if (isOptionsObject(targetOrOptions)) {
        configureBFastAuto(targetOrOptions);
    } else {
        target = targetOrOptions;
        if (maybeOptions) {
            configureBFastAuto(maybeOptions);
        }
    }

    const scope: GlobalScope =
        target ||
        (typeof globalThis !== 'undefined'
            ? globalThis
            : typeof window !== 'undefined'
              ? window
              : typeof global !== 'undefined'
                ? (global as any)
                : null);

    if (!scope || typeof scope.fetch !== 'function') {
        return;
    }

    if (originalFetchRef !== null) {
        return; // Already installed (configuration updated above if options provided)
    }

    originalFetchRef = scope.fetch;
    currentScope = scope;

    const bfastAccept = 'application/x-bfast, application/json;q=0.9, */*;q=0.8';

    scope.fetch = async function (
        input: RequestInfo | URL,
        init?: RequestInit
    ): Promise<Response> {
        let headers: Headers;
        const isInputRequest = typeof Request !== 'undefined' && input instanceof Request;

        if (init?.headers) {
            headers = new Headers(init.headers);
        } else if (isInputRequest) {
            headers = new Headers((input as Request).headers);
        } else {
            headers = new Headers();
        }

        const accept = headers.get('Accept') || '';
        if (!accept) {
            headers.set('Accept', bfastAccept);
        } else if (!accept.includes('application/x-bfast')) {
            headers.set('Accept', `application/x-bfast, ${accept}`);
        }

        const sessionMgr = autoConfig.sessionManager || defaultClientSessionManager;
        let handshakeCtx: HandshakeRequestContext | undefined = undefined;
        if (autoConfig.encrypt !== false && !autoConfig.key) {
            handshakeCtx = sessionMgr.attachHandshakeHeaders(headers, input);
        }

        let effectiveInit = init;

        // Optional automatic JSON request body encryption
        if (autoConfig.encryptRequests && init?.body && typeof init.body === 'string') {
            const ct = (headers.get('Content-Type') || '').toLowerCase();
            if (!ct || ct.includes('application/json')) {
                let parsedJson: any;
                let validJson = false;
                try {
                    parsedJson = JSON.parse(init.body);
                    validJson = true;
                } catch {
                    validJson = false;
                }

                if (validJson) {
                    let reqKey: Uint8Array | undefined;
                    if (autoConfig.key) {
                        reqKey =
                            autoConfig.key instanceof Uint8Array
                                ? autoConfig.key
                                : new Uint8Array(autoConfig.key);
                    } else if (autoConfig.encrypt !== false) {
                        const sess = await sessionMgr.ensureSessionKey(
                            input,
                            originalFetchRef!,
                            headers
                        );
                        reqKey = sess.key;
                        headers.set(SESSION_HEADER, sess.sessionId);
                        handshakeCtx = sessionMgr.attachHandshakeHeaders(headers, input);
                    }

                    const encodedBody = BFastEncoder.encode(parsedJson, {
                        compress: autoConfig.compressRequests ?? true,
                        key: reqKey,
                    });
                    headers.set('Content-Type', 'application/x-bfast');
                    effectiveInit = {
                        ...init,
                        body: encodedBody as unknown as BodyInit,
                    };
                }
            }
        }

        let response: Response;
        if (isInputRequest && !effectiveInit) {
            const req = new Request(input as Request, { headers });
            response = await originalFetchRef!(req);
        } else {
            response = await originalFetchRef!(input, {
                ...effectiveInit,
                headers,
            });
        }

        return patchResponseIfBFast(response, input, handshakeCtx);
    };
}

/**
 * Uninstall the B-FAST fetch monkeypatch, restoring the original fetch implementation.
 */
export function uninstallBFastAuto(): void {
    if (currentScope && originalFetchRef) {
        currentScope.fetch = originalFetchRef;
        originalFetchRef = null;
        currentScope = null;
    }
}

// Auto-install by default on import
installBFastAuto();
