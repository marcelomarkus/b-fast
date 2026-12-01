# 🔒 Encrypted Wire: Application-Layer End-to-End Encryption (E2EE)

B-FAST introduces native **Encrypted Wire**, bringing authenticated **Application-Layer End-to-End Encryption (E2EE)** to high-speed data transfer between Python, Rust, and TypeScript.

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

## ⚡ Zero-Regression Fast Path

B-FAST's Encrypted Wire follows strict zero-cost engineering principles:

* **0.00% Overhead on Standard Payloads**: When no encryption key is supplied (`key=None`), B-FAST executes the standard bare-metal Rust fast-path with zero extra branches or memory overhead.
* **Compact 32-Byte Wire Overhead**: The encrypted format adds only **32 bytes** to the wire:
    * `4 bytes`: Magic header (`b"BF"`) + Format byte (`0x82` compressed, `0x81` uncompressed) + Version (`0x00`).
    * `12 bytes`: Cryptographically secure unique random Nonce.
    * `16 bytes`: Authenticated integrity Tag appended to the ciphertext.
* **Instant Anti-Tampering Rejection**: Any packet or frame with even a single bit tampered with is rejected immediately during verification, preventing malicious memory allocation or deserialization attacks.

---

## 🐍 Python Usage

### 1. Generating Keys & Basic Encoding

Keys are standard 32-byte (256-bit) cryptographically secure random bytes:

```python
import b_fast

# Generate a 32-byte cryptographically secure key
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

If a client attempts to decode without the key or with an invalid key:

```python
# Missing key
b_fast.decode(encrypted_bytes)
# Raises: b_fast.AuthenticationError: Payload is encrypted. A 32-byte key must be provided.

# Tampered byte
tampered = bytearray(encrypted_bytes)
tampered[-1] ^= 0x01
b_fast.decode(bytes(tampered), key=key)
# Raises: b_fast.AuthenticationError: Decryption authentication failed
```

---

### 2. FastAPI End-to-End Encryption

Secure HTTP responses directly at the application layer:

```python
from fastapi import FastAPI
import b_fast
from b_fast import BFastResponse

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
```

---

### 3. Encrypted Streaming & WebSockets

B-FAST supports native streaming frame encryption (`FRAME_ENCRYPTED = 0x03`):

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

`bfast-client` includes universal Encrypted Wire support:
* **Node.js**: Hardware-accelerated via `node:crypto`.
* **Browser & Web Workers**: Pure TypeScript zero-dependency engine using native `BigInt`.

### 1. Transparent Fetch Decryption

```typescript
import { bfastFetch } from 'bfast-client';

const CLIENT_KEY = new Uint8Array([/* 32-byte key */]);

// Fetch and automatically decrypt application-layer payload
const account = await bfastFetch('/api/user/balance', {
    decryptKey: CLIENT_KEY,
});

console.log(account.balance); // 98450.20
```

### 2. Manual Decoder & Encoder

```typescript
import { BFastDecoder, BFastEncoder, generateKey } from 'bfast-client';

// Generate 32-byte key
const key = generateKey();

// Encode and encrypt
const encoder = new BFastEncoder();
const encryptedBytes = encoder.encode({ secret: "classified" }, { key });

// Decrypt and decode
const decoder = new BFastDecoder();
const result = decoder.decode(encryptedBytes, { key });
console.log(result.secret); // "classified"
```

### 3. Encrypted Streaming Decryption

```typescript
import { BFastStreamDecoder } from 'bfast-client';

const streamDecoder = new BFastStreamDecoder({ key: CLIENT_KEY });

// Feed incoming WebSocket or SSE chunks
function onWebSocketChunk(chunk: Uint8Array) {
    const frames = streamDecoder.feed(chunk);
    for (const frame of frames) {
        console.log("Decrypted real-time frame:", frame);
    }
}
```

---

## 📊 Wire Overhead & Benchmark

Benchmark encrypting and decrypting **50,000 financial records** (~1 MB uncompressed):

| Operation | Standard B-FAST | Encrypted Wire (E2EE) | Delta Overhead |
|:---|:---:|:---:|:---:|
| **Encode Throughput** | ~2,520,000 rec/s | ~2,810,000 rec/s | < 1 ms |
| **Decode Throughput** | ~697,000 rec/s | ~580,000 rec/s | ~14 ms |
| **Payload Size Overhead** | 0.98 MB | 0.98 MB | **+32 Bytes** |
| **Tamper Protection** | Format check | **Cryptographic MAC** | **Instant Bit-Level Rejection** |
