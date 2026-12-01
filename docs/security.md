# 🔒 Encrypted Wire: Application-Layer End-to-End Encryption (E2EE)

B-FAST provides native **Encrypted Wire**, bringing authenticated **Application-Layer End-to-End Encryption (E2EE)** across every framework, DataFrame engine, Web Worker, and streaming transport in Python and TypeScript.

---

## 🛡️ The Blind Proxy Paradigm

!!! important "Why TLS at the Edge is No Longer Enough"
    Today, virtually every application relies on **TLS/HTTPS**. However, TLS operates strictly at the transport layer and is almost universally terminated at the infrastructure edge (**Cloudflare, AWS ALB, Nginx, Kubernetes Ingress**).

    From the ingress proxy inward, data travels unencrypted across the company's internal VPC network, exposing sensitive analytical payloads to internal packet sniffing, compromise of internal microservices, and reverse proxy logs.

    **B-FAST brings Application-Layer End-to-End Encryption (Application-Layer E2EE):**

    * **Fintechs & Banking**: Financial transactions, balances, and ledger records emitted by Python/Rust backends can **only** be decrypted by the authorized client browser or mobile client — completely immune to internal MITM attacks on AWS/GCP VPC networks.
    * **WebSockets & P2P Networks**: Continuous, tamper-proof transmission between decentralized nodes, workers, or microservices across untrusted transit networks.
    * **Multi-Tenant & Zero-Trust**: Ingress and edge infrastructure proxies blindly route raw binary bytes without possessing the cryptographic keys required to inspect, leak, or log analytical records.

---

## ⚡ Two Ways to Use Encrypted Wire (Plus 0.00% Default)

Encrypted Wire is **100% opt-in**. When disabled (the default), B-FAST runs its standard unencrypted fast-path with **0.00% overhead**. When enabled, you can choose between two modes across the entire ecosystem:

1. **Zero-Config Automatic Mode (`encrypt="auto"`) ⭐ *Recommended***: Automatic ephemeral session negotiation with zero manual key distribution.
2. **Explicit Key Mode (`key=...`)**: Bring your own static key or dynamic per-tenant / per-user key resolver function (`key=lambda req: ...`).

---

## 🚀 1. Recommended: Zero-Config Automatic E2EE (`encrypt="auto"`) ⭐

Add **one parameter** on your backend and **one import** on your frontend — every existing `fetch()` call automatically negotiates end-to-end encryption without rewriting routes or managing keys manually:

### Backend (FastAPI / Starlette)

```python
from fastapi import FastAPI
from b_fast.fastapi import BFastMiddleware

app = FastAPI()

# Enable automatic application-layer E2EE across all JSON routes
app.add_middleware(BFastMiddleware, compress=True, encrypt="auto")


@app.get("/api/user/balance")
def get_balance():
    return {"user_id": "usr_42", "balance": 98450.20, "currency": "USD"}
```

You can also enable `encrypt="auto"` per-route without middleware on `BFastResponse` and `BFastStreamingResponse`:

```python
from b_fast import BFastResponse, BFastStreamingResponse

@app.get("/api/ledger")
def get_ledger():
    return BFastResponse({"balance": 98450.20}, encrypt="auto")

@app.get("/api/ticks/stream")
def stream_ticks():
    return BFastStreamingResponse(tick_generator(), encrypt="auto")
```

### Backend (Django & Django Ninja)

```python
# settings.py
MIDDLEWARE = [
    "b_fast.django.BFastDjangoMiddleware",
    # ...
]
BFAST_ENCRYPT = "auto"
```

Or per-view with `BFastHttpResponse`, `BFastStreamingHttpResponse`, and Django Ninja `BFastRenderer`:

```python
from b_fast.django import BFastHttpResponse, BFastStreamingHttpResponse, BFastRenderer

def balance_view(request):
    return BFastHttpResponse({"balance": 98450.20}, encrypt="auto", request=request)
```

### Frontend (`bfast-client/auto`)

```typescript
// Add once at your application entrypoint (main.ts / index.tsx)
import 'bfast-client/auto';

// Existing fetch() calls automatically negotiate E2EE and decrypt transparently!
const response = await fetch('/api/user/balance');
const account = await response.json();
console.log(account.balance); // 98450.20
```

To also automatically encrypt outgoing `POST` / `PUT` / `PATCH` JSON request bodies:

```typescript
import { configureBFastAuto } from 'bfast-client/auto';

configureBFastAuto({ encryptRequests: true });
```

---

## 🔑 2. Explicit Key Mode (`key=...`)

When you want strict pre-shared keys, user-derived keys, or multi-tenant isolation, pass `key` directly:

### Python Frameworks & Data Science

```python
import b_fast
from b_fast import (
    BFastMiddleware,
    BFastResponse,
    BFastSocketStreamer,
    encode_dataframe,
    decode_dataframe,
    encode_mcp_resource,
    decode_mcp_resource,
)

key = b_fast.generate_key()

# 1. Static key or dynamic per-request resolver in FastAPI / Django
app.add_middleware(BFastMiddleware, key=key)
# Or dynamic per-tenant key:
# app.add_middleware(BFastMiddleware, key=lambda req: get_tenant_key(req))

# 2. Polars, Pandas & PyArrow DataFrames
encrypted_df = encode_dataframe(df, orient="records", key=key)
restored_df = decode_dataframe(encrypted_df, engine="polars", key=key)

# 3. MCP & FastMCP Agent Resources
mcp_items = encode_mcp_resource({"revenue": 900000}, key=key)
decoded_mcp = decode_mcp_resource(mcp_items, key=key)

# 4. Native OS Socket Streaming
with BFastSocketStreamer(sock, native=True, key=key) as streamer:
    streamer.stream(records)
```

### TypeScript Ecosystem (`auto`, `bfastFetch`, Workers, `BFastTable`, Streams)

```typescript
import { configureBFastAuto } from 'bfast-client/auto';
import { bfastFetch, bfastStreamFetch, BFastTable } from 'bfast-client';
import { bfastFetchWorker } from 'bfast-client/worker';

// Option A: Configure explicit key globally for bfast-client/auto
configureBFastAuto({ key: CLIENT_KEY });

// Option B: Standalone helpers (all support both Auto-E2EE by default AND explicit decryptKey)
const data = await bfastFetch('/api/ledger', { decryptKey: CLIENT_KEY });
const heavyData = await bfastFetchWorker('/api/analytics', { decryptKey: CLIENT_KEY });
const table = await BFastTable.fetch('/api/dataframe', { decryptKey: CLIENT_KEY });

for await (const tick of bfastStreamFetch('/api/ticks/stream', { decryptKey: CLIENT_KEY })) {
    console.log(tick);
}
```

---

## 🛠️ 3. Manual Low-Level Control (Custom Transports & P2P)

!!! important "Do you need manual implementation?"
    If you use `bfast-client/auto` (or `bfastFetch`, `bfastFetchWorker`, `BFastTable.fetch`, `bfastStreamFetch`), **you do NOT need manual encoding/decoding**. The APIs below are intended strictly for custom transports (raw WebSockets, P2P channels, custom worker pipelines, or frameworks like Flask/Litestar/aiohttp).

### Python Primitives & Custom Framework Negotiation

```python
import b_fast

# Direct payload encryption / decryption / lazy view
key = b_fast.generate_key()
encrypted = b_fast.encode({"account": "ACC-01", "balance": 1250000.75}, key=key)
decoded = b_fast.decode(encrypted, key=key)
lazy_view = b_fast.decode_lazy(encrypted, key=key)

# Ephemeral keypair exchange for custom P2P / WebSocket protocols
priv_a, pub_a = b_fast.generate_keypair()
priv_b, pub_b = b_fast.generate_keypair()
shared_a = b_fast.derive_shared_key(priv_a, pub_b, is_initiator=True)
shared_b = b_fast.derive_shared_key(priv_b, pub_a, is_initiator=False)
assert shared_a == shared_b

# Framework-agnostic HTTP session negotiation (Flask, Quart, Litestar, aiohttp)
active_key, extra_headers = b_fast.resolve_encryption_context(request.headers, encrypt="auto")
```

### TypeScript Low-Level Buffers

```typescript
import {
    BFastDecoder,
    BFastEncoder,
    BFastStreamDecoder,
    BFastTable,
    generateKey,
    generateKeyPair,
    deriveSharedKey,
} from 'bfast-client';
import { decodeInWorker } from 'bfast-client/worker';

const key = generateKey();

// Raw object encode/decode
const encryptedBytes = BFastEncoder.encode({ secret: 'classified' }, { key });
const result = BFastDecoder.decode(encryptedBytes, { key });

// Off-main-thread buffer decryption + decoding
const workerResult = await decodeInWorker(encryptedBytes, { key });

// Columnar WebGL buffer decryption -> TypedArrays
const table = BFastTable.from(encryptedTableBytes, { key });
const prices = table.getFloat64Array('price');

// Raw WebSocket frame stream decryption
const streamDecoder = new BFastStreamDecoder({ key });
const frames = streamDecoder.feed(incomingWebSocketChunk);
```
