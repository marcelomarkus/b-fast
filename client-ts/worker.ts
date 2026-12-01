import { BFastDecoder, DecodeOptions, SchemaValidator, validateWithSchema } from './index';
import {
    BFastClientSessionManager,
    defaultClientSessionManager,
    HandshakeRequestContext,
    isEncryptedPayload,
} from './crypto';
import type { WorkerDecodeRequest, WorkerDecodeResponse } from './worker-thread';

export interface BFastWorkerPoolOptions {
    /**
     * Number of workers in the pool. Defaults to navigator.hardwareConcurrency (or 2 in Node.js), clamped between 1 and 8.
     */
    size?: number;
    /**
     * Custom URL or path to the worker thread script.
     */
    workerUrl?: string | URL;
    /**
     * Whether to disable workers and use main-thread fallback directly.
     */
    disableWorkers?: boolean;
}

export interface BFastWorkerFetchOptions<T = any> extends RequestInit {
    decryptKey?: Uint8Array | ArrayBuffer;
    encrypt?: boolean | 'auto';
    typedArrays?: boolean;
    schema?: SchemaValidator<T>;
    sessionManager?: BFastClientSessionManager;
}

interface WorkerHandle {
    worker: any;
    isNode: boolean;
    pendingCount: number;
    pendingRequests: Map<number, { resolve: (res: any) => void; reject: (err: any) => void }>;
}

export class BFastWorkerPool {
    private handles: WorkerHandle[] = [];
    private nextRequestId = 1;
    private options: BFastWorkerPoolOptions;
    private isTerminated = false;

    constructor(options: BFastWorkerPoolOptions = {}) {
        this.options = options;
        if (!options.disableWorkers) {
            this.initPool();
        }
    }

    private initPool(): void {
        const defaultSize =
            typeof navigator !== 'undefined' && navigator.hardwareConcurrency
                ? Math.min(Math.max(navigator.hardwareConcurrency - 1, 1), 8)
                : 2;
        const poolSize = this.options.size ?? defaultSize;

        for (let i = 0; i < poolSize; i++) {
            const handle = this.createWorkerHandle();
            if (handle) {
                this.handles.push(handle);
            }
        }
    }

    private createWorkerHandle(): WorkerHandle | null {
        let worker: any = null;
        let isNode = false;

        // 1. Try Node.js worker_threads
        if (typeof process !== 'undefined' && process.versions && process.versions.node) {
            try {
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const { Worker } = require('worker_threads');
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const path = require('path');
                const scriptPath = this.options.workerUrl
                    ? String(this.options.workerUrl)
                    : path.join(__dirname, 'worker-thread.js');
                worker = new Worker(scriptPath);
                isNode = true;
            } catch (_) {
                // Node worker failed or not in environment
            }
        }

        // 2. Try Browser Web Worker
        if (!worker && typeof Worker !== 'undefined') {
            try {
                let url: string | URL;
                if (this.options.workerUrl) {
                    url = this.options.workerUrl;
                } else {
                    const base = typeof location !== 'undefined' ? location.href : 'http://localhost';
                    url = new URL('./worker-thread.js', base);
                }
                worker = new Worker(url, { type: 'module' });
                isNode = false;
            } catch (_) {
                // Browser worker failed
            }
        }

        if (!worker) {
            return null;
        }

        const handle: WorkerHandle = {
            worker,
            isNode,
            pendingCount: 0,
            pendingRequests: new Map(),
        };

        const onMessage = (response: WorkerDecodeResponse) => {
            if (!response || typeof response.id !== 'number') return;
            const pending = handle.pendingRequests.get(response.id);
            if (pending) {
                handle.pendingRequests.delete(response.id);
                handle.pendingCount--;
                if (response.success) {
                    pending.resolve(response.result);
                } else {
                    pending.reject(new Error(response.error || 'Failed to decode in worker'));
                }
            }
        };

        const onError = (error: any) => {
            for (const [id, pending] of handle.pendingRequests.entries()) {
                pending.reject(error instanceof Error ? error : new Error(String(error)));
                handle.pendingRequests.delete(id);
            }
            handle.pendingCount = 0;
        };

        if (isNode) {
            worker.on('message', onMessage);
            worker.on('error', onError);
        } else {
            worker.onmessage = (e: MessageEvent) => onMessage(e.data);
            worker.onerror = (e: ErrorEvent) => onError(e.error || e.message);
        }

        return handle;
    }

    /**
     * Decode (and optionally decrypt) a B-FAST binary payload off the main thread.
     * Zero-copy transfers the underlying ArrayBuffer when available.
     */
    async decode<T = any>(
        buffer: ArrayBuffer | Uint8Array | any,
        options?: DecodeOptions<T>
    ): Promise<T> {
        if (this.isTerminated) {
            throw new Error('BFastWorkerPool is terminated');
        }

        if (this.handles.length === 0) {
            return BFastDecoder.decode<T>(buffer, options);
        }

        let bestHandle = this.handles[0];
        for (let i = 1; i < this.handles.length; i++) {
            if (this.handles[i].pendingCount < bestHandle.pendingCount) {
                bestHandle = this.handles[i];
            }
        }

        const id = this.nextRequestId++;
        const schema = options?.schema;
        const cloneableOptions: DecodeOptions | undefined = options
            ? {
                  isCompressed: options.isCompressed,
                  typedArrays: options.typedArrays,
                  key: options.key
                      ? options.key instanceof Uint8Array
                          ? new Uint8Array(options.key)
                          : new Uint8Array(options.key)
                      : undefined,
              }
            : undefined;

        const req: WorkerDecodeRequest = {
            id,
            action: 'decode',
            buffer,
            options: cloneableOptions,
        };

        const decoded = await new Promise<any>((resolve, reject) => {
            bestHandle.pendingRequests.set(id, { resolve, reject });
            bestHandle.pendingCount++;

            const transfer: Transferable[] = [];
            if (buffer instanceof ArrayBuffer) {
                transfer.push(buffer);
            } else if (ArrayBuffer.isView(buffer) && buffer.buffer instanceof ArrayBuffer) {
                transfer.push(buffer.buffer);
            }

            try {
                bestHandle.worker.postMessage(req, transfer);
            } catch (postErr) {
                try {
                    bestHandle.worker.postMessage(req);
                } catch (retryErr) {
                    bestHandle.pendingRequests.delete(id);
                    bestHandle.pendingCount--;
                    try {
                        const syncDecoded = BFastDecoder.decode<T>(buffer, options);
                        resolve(syncDecoded);
                    } catch (syncErr) {
                        reject(syncErr);
                    }
                }
            }
        });

        return schema ? validateWithSchema<T>(decoded, schema) : (decoded as T);
    }

    /**
     * Terminate all workers in the pool.
     */
    terminate(): void {
        this.isTerminated = true;
        for (const handle of this.handles) {
            if (handle.isNode) {
                handle.worker.terminate();
            } else if (typeof handle.worker.terminate === 'function') {
                handle.worker.terminate();
            }
            handle.pendingRequests.clear();
            handle.pendingCount = 0;
        }
        this.handles = [];
    }
}

let sharedPool: BFastWorkerPool | null = null;

/**
 * Get the global shared B-FAST worker pool instance.
 */
export function getSharedBFastWorkerPool(options?: BFastWorkerPoolOptions): BFastWorkerPool {
    if (!sharedPool) {
        sharedPool = new BFastWorkerPool(options);
    }
    return sharedPool;
}

/**
 * Terminate and clear the global shared worker pool.
 */
export function terminateSharedWorkerPool(): void {
    if (sharedPool) {
        sharedPool.terminate();
        sharedPool = null;
    }
}

/**
 * Decode (and optionally decrypt) B-FAST binary payload off the main thread in a Web Worker.
 */
export async function decodeInWorker<T = any>(
    buffer: ArrayBuffer | Uint8Array | any,
    options?: DecodeOptions<T>
): Promise<T> {
    const pool = getSharedBFastWorkerPool();
    return pool.decode<T>(buffer, options);
}

/**
 * High-performance fetch wrapper that requests B-FAST, negotiates optional Auto-E2EE,
 * and offloads decryption + decoding to a Web Worker.
 */
export async function bfastFetchWorker<T = any>(
    input: RequestInfo | URL,
    init?: BFastWorkerFetchOptions<T>
): Promise<T> {
    const headers = new Headers(init?.headers || {});
    if (!headers.has('Accept')) {
        headers.set('Accept', 'application/x-bfast, application/json, */*');
    }

    const sessionMgr = init?.sessionManager || defaultClientSessionManager;
    let handshakeCtx: HandshakeRequestContext | undefined = undefined;
    if (init?.encrypt !== false && !init?.decryptKey) {
        handshakeCtx = sessionMgr.attachHandshakeHeaders(headers, input);
    }

    const response = await fetch(input, {
        ...init,
        headers,
    });

    if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
    }

    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/x-bfast') || contentType.includes('application/vnd.bfast')) {
        const arrayBuffer = await response.arrayBuffer();
        const probe = new Uint8Array(arrayBuffer);
        const wasEncrypted = isEncryptedPayload(probe);
        const resolvedKey = wasEncrypted
            ? handshakeCtx
                ? sessionMgr.resolveResponseKey(response, handshakeCtx, init?.decryptKey)
                : init?.decryptKey
            : undefined;

        return decodeInWorker<T>(arrayBuffer, {
            key: resolvedKey,
            typedArrays: init?.typedArrays,
            schema: init?.schema,
        });
    }

    return response.json();
}
