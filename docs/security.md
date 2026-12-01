# 🔒 Encrypted Wire: Application-Layer End-to-End Encryption (E2EE)

B-FAST introduces native **Encrypted Wire**, bringing authenticated **Application-Layer End-to-End Encryption (E2EE)** to high-speed data transfer between Python and TypeScript.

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

## ⚡ Opt-In & Zero-Regression by Design

Encrypted Wire is **100% opt-in** so standard routes keep maximum raw serialization speed:

* **Zero Impact When Disabled**: When no encryption key is supplied (`key=None`), B-FAST runs its standard unencrypted path with **0.00% overhead**.
* **Authenticated Anti-Tampering**: Every encrypted payload and streaming frame is cryptographically authenticated. Any modified or corrupted packet is rejected immediately (`AuthenticationError`) before decoding.
* **Compression Aware**: Works seamlessly with B-FAST's adaptive compression (`compress=True` or `compress=False`).

---

## 🐍 Python Usage

### 1. Generating Keys & Basic Encoding

Use `b_fast.generate_key()` to create a cryptographically secure key, or pass your own key `bytes`:

```python
import b_fast

# Generate a cryptographically secure key
key = b_fast.generate_key()

# Sensitive financial payload
account_data = {
    "account_id": "acc_992817",
    "balance": 1250000.75,
    "transactions": [
        {"id": 1, "amount": 100.0, "desc": "Wire transfer"},
        {"id": 2, "amount": 450.50, "desc": "Instant payment"},
    ],
}

# 1. Encrypt and encode (compressed by default)
encrypted_bytes = b_fast.encode(account_data, key=key)

# 2. Decrypt and decode
decrypted_data = b_fast.decode(encrypted_bytes, key=key)
assert decrypted_data == account_data

# 3. Decrypt directly into zero-allocation Lazy View
lazy_view = b_fast.decode_lazy(encrypted_bytes, key=key)
print(lazy_view["balance"])  # 1250000.75
```

If a client attempts to decode without the key, with the wrong key, or with a tampered payload, `b_fast.AuthenticationError` is raised:

```python
# Missing key
b_fast.decode(encrypted_bytes)
# Raises: b_fast.AuthenticationError

# Tampered payload
tampered = bytearray(encrypted_bytes)
tampered[-1] ^= 0x01
b_fast.decode(bytes(tampered), key=key)
# Raises: b_fast.AuthenticationError
```

---

### 2. FastAPI End-to-End Encryption

Secure HTTP responses directly at the application layer with `BFastResponse` and `BFastStreamingResponse`:

```python
from fastapi import FastAPI
import b_fast
from b_fast import BFastResponse, BFastStreamingResponse

app = FastAPI()

# Shared key or per-session derived key
CLIENT_SECRET_KEY = b_fast.generate_key()

@app.get("/api/user/balance", response_class=BFastResponse)
def get_balance():
    return BFastResponse(
        {
            "user_id": "usr_42",
            "balance": 98450.20,
            "currency": "USD",
        },
        key=CLIENT_SECRET_KEY,
    )

@app.get("/api/ticks/stream")
def stream_ticks():
    return BFastStreamingResponse(tick_generator(), key=CLIENT_SECRET_KEY)
```

---

### 3. Encrypted Streaming & WebSockets

`BFastStreamEncoder` and `BFastStreamDecoder` support frame-level encryption for continuous streams and WebSockets:

```python
from b_fast.streaming import BFastStreamEncoder, BFastStreamDecoder

# Server streaming encoder
encoder = BFastStreamEncoder(key=CLIENT_SECRET_KEY)
stream_bytes = encoder.encode_frame({"tick": 1, "price": 142.50})

# Client streaming decoder
decoder = BFastStreamDecoder(key=CLIENT_SECRET_KEY)
frames = decoder.feed(stream_bytes)
for frame in frames:
    print(frame)  # {'tick': 1, 'price': 142.5}
```

---

## 💻 TypeScript Client Usage

`bfast-client` supports Encrypted Wire across **Browsers**, **Web Workers**, **Node.js**, **Bun**, and **Deno** with zero external dependencies.

### 1. Transparent Fetch Decryption (`bfastFetch`)

```typescript
import { bfastFetch } from 'bfast-client';

const CLIENT_KEY = new Uint8Array([/* secret key bytes */]);

// Fetch and automatically decrypt application-layer payload
const account = await bfastFetch('/api/user/balance', {
    decryptKey: CLIENT_KEY,
});

console.log(account.balance); // 98450.20
```

### 2. Manual Low-Level Control (`BFastEncoder` / `BFastDecoder`)

!!! note "When to use manual encoders/decoders"
    Use `BFastEncoder`, `BFastDecoder`, and `BFastStreamDecoder` directly only when you need low-level control over raw binary buffers (such as custom WebSocket transports, P2P channels, or custom worker pipelines). For HTTP endpoints, prefer `bfastFetch`.

```typescript
import { BFastDecoder, BFastEncoder, BFastStreamDecoder, generateKey } from 'bfast-client';

// Generate secret key
const key = generateKey();

// Encode and encrypt
const encoder = new BFastEncoder();
const encryptedBytes = encoder.encode({ secret: "classified" }, { key });

// Decrypt and decode
const decoder = new BFastDecoder();
const result = decoder.decode(encryptedBytes, { key });
console.log(result.secret); // "classified"

// Encrypted streaming decoder (WebSockets / SSE)
const streamDecoder = new BFastStreamDecoder({ key });
function onWebSocketChunk(chunk: Uint8Array) {
    const frames = streamDecoder.feed(chunk);
    for (const frame of frames) {
        console.log("Decrypted real-time frame:", frame);
    }
}
```
