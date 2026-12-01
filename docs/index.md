<p align="center">
  <img src="assets/bfast-black.svg#gh-light-mode-only" alt="B-FAST" width="500" />
  <img src="assets/bfast-white.svg#gh-dark-mode-only" alt="B-FAST" width="500" />
</p>

<p align="center">
  <a href="https://github.com/marcelomarkus/b-fast/actions/workflows/tests.yml"><img src="https://github.com/marcelomarkus/b-fast/actions/workflows/tests.yml/badge.svg" alt="CI"></a>
  <a href="https://marcelomarkus.github.io/b-fast/"><img src="https://github.com/marcelomarkus/b-fast/actions/workflows/docs.yml/badge.svg" alt="Documentation"></a>
  <a href="https://pypi.org/project/bfast-py/"><img src="https://img.shields.io/pypi/v/bfast-py?color=blue&logo=pypi&logoColor=white" alt="PyPI version"></a>
  <a href="https://pypi.org/project/bfast-py/"><img src="https://img.shields.io/pypi/pyversions/bfast-py?logo=python&logoColor=white" alt="Python versions"></a>
  <a href="https://www.npmjs.com/package/bfast-client"><img src="https://img.shields.io/npm/v/bfast-client?color=crimson&logo=npm&logoColor=white" alt="npm version"></a>
  <a href="https://chromewebstore.google.com/detail/b-fast-inspector/nbjopcagmflkmgfppkeijcpbkobkgehp"><img src="https://img.shields.io/badge/Chrome%20Web%20Store-B--FAST%20Inspector-blue?logo=googlechrome&logoColor=white" alt="Chrome Web Store"></a>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
  <a href="https://marcelomarkus.github.io/b-fast/performance/"><img src="https://img.shields.io/badge/Speedup-Up%20to%205.7x%20vs%20orjson-brightgreen?logo=speedtest&logoColor=white" alt="Performance"></a>
  <a href="https://app.codspeed.io/marcelomarkus/b-fast?utm_source=badge"><img src="https://img.shields.io/endpoint?url=https://codspeed.io/badge.json" alt="CodSpeed"/></a>
</p>

<h3 align="center">The high-speed binary wire for modern Python & TypeScript.</h3>
<p align="center">
  <strong>Faster than orjson. Simpler than Protobuf. Inspectable in your browser.</strong>
</p>

B-FAST is an ultra-high performance binary serialization protocol, developed in Rust for Python and TypeScript ecosystems. It's designed to replace JSON in critical routes where latency, CPU usage, and bandwidth are bottlenecks.

> *"Performance is not just about speed — it's about efficiency where it matters most."*

### ⚡ At a Glance: The Modern Binary Paradigm

| Capability | JSON / orjson | Protocol Buffers (gRPC) | ⚡ **B-FAST** |
|:---|:---:|:---:|:---:|
| **Wire Format** | Text (Heavy) | Binary Compact | **Binary + Adaptive Compression** |
| **Schema Overhead** | ❌ None | ⚠️ Strict `.proto` compilation | **❌ None (Plug & Play)** |
| **Pydantic & Python Models** | Slow (`model_dump()`) | Manual field mapping | **⚡ Native Memory Access** |
| **Browser DevTools** | ✅ Native readable text | ❌ Raw unreadable binary | **⚡ [B-FAST Inspector](https://chromewebstore.google.com/detail/b-fast-inspector/nbjopcagmflkmgfppkeijcpbkobkgehp) Extension** |
| **Streaming Throughput** | ~22,000 frames/s | Moderate | **🚀 > 3,100,000 frames/s** |
| **Scientific & NumPy Data** | Slow array serialization | Manual raw bytes | **⚡ Native Array Speed (14-96x)** |
| **Application-Layer E2EE** | ❌ None (Transport only) | ❌ Manual encryption | **🔒 Native E2EE (Encrypted Wire)** |

## 🚀 Features & Architecture

<div class="grid cards" markdown>

-   __⚡ Extreme Performance__

    ---

    **2.01 ms** for 10k objects (**4.1x faster** than orjson, **6.0x vs JSON**). Up to **24x faster** primitive serialization via Rust fast-paths.

    [:octicons-arrow-right-24: View Benchmarks](performance.md)

-   __🔒 Encrypted Wire (E2EE)__

    ---

    Native application-layer end-to-end encryption (**The Blind Proxy Paradigm**). Keep banking and analytical payloads safe even when TLS terminates at the edge.

    [:octicons-arrow-right-24: Encrypted Wire Guide](security.md)

-   __🌊 Real-Time Streaming & MCP__

    ---

    Continuous binary streaming (`application/x-bfast-stream`), chunked HTTP transfer, and Model Context Protocol (MCP) tool results.

    [:octicons-arrow-right-24: FastMCP & Streaming Guide](mcp.md)

-   __🐍 Python APIs & Data Science__

    ---

    Drop-in integrations for **FastAPI**, **Django Ninja**, **Polars**, and **Pandas** with native DataFrame serialization.

    [:octicons-arrow-right-24: Integrations Guide](integrations.md)

-   __💻 Modern TypeScript & TanStack Query__

    ---

    Zero-config client for browsers and Node.js with **TanStack Query** options, **Zod / Standard Schema** validation, and WebAssembly acceleration.

    [:octicons-arrow-right-24: Frontend Guide](frontend.md)

-   __🤖 AI & LLMs (`llms.txt`)__

    ---

    Standardized documentation endpoint for **OpenCode**, **Cursor**, **Claude Code**, and **Copilot** with zero hallucination.

    [:octicons-arrow-right-24: AI & LLM Guide](ai.md)

-   __📚 Complete API Reference__

    ---

    Complete reference for all classes, methods, parameters, and helper utilities in Python and TypeScript.

    [:octicons-arrow-right-24: API Reference](api.md)

</div>

## 💡 The Philosophy: Smart Serialization

B-FAST was born from the recognition that modern applications need more than just fast serialization — they need **smart serialization** that adapts to real-world constraints. After extensive optimization, B-FAST operates in the **sub-microsecond realm** (**676 ns** encode / **754 ns** decode for 100 objects), achieving **4.1x faster** than orjson for objects, **5.7x faster** on slow networks, and over **3,180,000 frames/s** in streaming protocol.

> **Philosophy:** We believe that the future of data transfer lies not in raw CPU speed alone, but in intelligent protocols that minimize network overhead while maintaining excellent performance. B-FAST represents our contribution to a more efficient, bandwidth-conscious web.

## 🛡️ The Blind Proxy Paradigm: Application-Layer E2EE

Today, virtually every application relies on **TLS/HTTPS**. However, TLS operates strictly at the transport layer and is almost universally terminated at the infrastructure edge (**Cloudflare, AWS ALB, Nginx, Kubernetes Ingress**).

From the ingress proxy inward, data travels unencrypted across the company's internal VPC network, exposing sensitive data to internal network eavesdropping, packet inspection, and reverse proxy logging.

**B-FAST brings native Application-Layer End-to-End Encryption (E2EE):**

* **Fintechs & Banking**: Financial transactions, balances, and ledger records emitted by Python/Rust backends can **only** be decrypted by the authorized client browser or mobile client — completely immune to internal MITM attacks on AWS/GCP VPC networks.
* **WebSockets & P2P Networks**: Continuous, tamper-proof transmission between decentralized nodes, workers, or microservices across untrusted transit networks.
* **Multi-Tenant / Zero-Trust**: Ingress and edge infrastructure proxies blindly route raw binary bytes without possessing the cryptographic keys required to inspect, leak, or log analytical records.

[:octicons-arrow-right-24: Read the Encrypted Wire Guide](security.md){ .md-button .md-button--primary }

## 📊 Performance

<p align="center">
  <img src="assets/benchmark_chart.png" alt="B-FAST Performance Benchmarks" width="900">
</p>

<p align="center">
  <em>Comprehensive empirical benchmarks: B-FAST delivers 1.9x faster encode and 4.6x faster decode than Protobuf in real-world Python, 4.1x faster encoding than orjson, and over 3.18M frames/sec sustained streaming throughput.</em>
</p>

### 🚀 Simple Objects (10,000)
| Format | Time (ms) | Speedup vs JSON | Speedup vs orjson |
|--------|:---------:|:---------------:|:-----------------:|
| JSON (stdlib) | 12.0ms | 1.0x *(Base)* | — |
| orjson | 8.19ms | 1.5x | 1.0x *(Base)* |
| **B-FAST** | **2.01ms** | **🚀 6.0x faster** | **⚡ 4.1x faster** |

*B-FAST is **4.1x faster** than Python's fastest JSON library (`orjson`) and **6.0x faster** than standard `json`.*

### 🌊 Streaming Protocol (1,000 frames)
| Metric | Performance | Speedup / Throughput |
|--------|:-----------:|:--------------------:|
| **Streaming Decode (Aligned)** | **0.31ms (314µs)** | **~3,180,000 frames/s** (145x vs NDJSON) |
| **Streaming Decode (Fragmented)** | **0.32ms (322µs)** | **~3,100,000 frames/s** (Zero TCP penalty) |
| **Single Frame Latency** | **2.0ns** | **Real-time instant parsing** |
| **Sustained Stream Throughput** | **> 3,100,000 frames/s** | **Ultra-high-frequency telemetry & AI feeds** |

### 🔄 Round-Trip (Encode + Network + Decode)

#### 📡 100 Mbps (Slow Network)
| Format | Total Time | Speedup vs orjson |
|--------|------------|-------------------|
| JSON | 114.5ms | 0.8x |
| orjson | 91.7ms | 1.0x |
| **B-FAST (Compressed)** | **16.1ms** | **🚀 5.7x** |

#### 📡 1 Gbps (Fast Network)
| Format | Total Time | Speedup vs orjson |
|--------|------------|-------------------|
| JSON | 29.4ms | 0.5x |
| orjson | 15.3ms | 1.0x |
| **B-FAST (Compressed)** | **7.2ms** | **🚀 2.1x** |

#### 📡 10 Gbps (Ultra-Fast Network)
| Format | Total Time | Speedup vs orjson |
|--------|------------|-------------------|
| JSON | 20.9ms | 0.4x |
| orjson | 7.7ms | 1.0x |
| **B-FAST (Compressed)** | **6.3ms** | **🚀 1.2x** |

### 🥊 B-FAST vs Protocol Buffers (Protobuf)

Protocol Buffers is widely recognized as an industry standard for binary serialization. However, in modern Python applications (such as FastAPI services, APIs, and data microservices), working with Protobuf introduces significant friction and translation overhead.

In an end-to-end benchmark serializing and deserializing 10,000 structured application objects:

| Feature / Metric | Protocol Buffers | B-FAST | Advantage |
|------------------|:----------------:|:------:|-----------|
| **Schema Overhead** | Requires `.proto` files & compilation | **None** (Plug-and-play) | No boilerplate or build step |
| **Real-World Encode** *(From application models)* | 13.5ms *(Model → Proto → Wire)* | **7.2ms** *(Direct)* | **🚀 1.87x faster** |
| **Full Decode** *(To native Python dicts/lists)* | 87.1ms *(`MessageToDict`)* | **18.9ms** *(Native)* | **🚀 4.6x faster** |
| **Compressed Payload** | 374 KB | **410 KB** | Comparable compactness |
| **DevTools Debugging** | Requires external proxies & schemas | **Official DevTools Extension** | Inspect in browser Network tab |

**Why this matters in practice:**
- **No Translation Tax:** While Protobuf is fast in pure C++, Python applications spend substantial CPU cycles copying data between application models (like Pydantic or dicts) and generated Protobuf message classes. B-FAST works directly with your existing Python objects.
- **Immediate Usability:** Protobuf's initial decode only provides access to specialized message wrappers; converting them into standard Python collections takes over 87ms. B-FAST yields full, native Python structures immediately upon decoding.
- **Ergonomics:** You get compact binary serialization and high throughput without defining `.proto` contracts, maintaining schema versions, or running compiler toolchains.

## 🎯 Ideal Use Cases

- **📱 Mobile/IoT**: 89% data savings + 5.7x performance on slow networks
- **🌐 APIs with slow networks**: Up to 5.7x faster than orjson
- **📊 Data pipelines**: 14-96x speedup for NumPy arrays
- **🗜️ Storage/Cache**: Superior integrated compression
- **🚀 Simple objects**: 4.1x faster than orjson
- **🌊 Real-time Streaming**: > 12,500 frames/s with zero-allocation chunk parsing

## 📦 Installation

### Backend (Python)
```bash
uv add bfast-py
```
or
```bash
pip install bfast-py
```

### Frontend (TypeScript)
```bash
npm install bfast-client
```

## 🛠️ Basic Usage

### Python
```python
import b_fast
from pydantic import BaseModel

class User(BaseModel):
    id: int
    name: str
    email: str

# Create encoder
bf = b_fast.BFast()

# Sample data
users = [User(id=i, name=f"User {i}", email=f"user{i}@example.com") for i in range(1000)]

# Serialize (compress=True by default)
data = b_fast.encode(users)  # or bf.encode_packed(users)
print(f"Size: {len(data)} bytes")

# Deserialize (decompress=True by default)
decoded = b_fast.decode(data)  # or bf.decode_packed(data)
```

### TypeScript
```typescript
import { BFastDecoder } from 'bfast-client';

async function loadData() {
    const response = await fetch('/api/users');
    const buffer = await response.arrayBuffer();
    
    // Decode and decompress automatically
    const users = BFastDecoder.decode(buffer);
    console.log(users);
}
```

### 🔍 DevTools Extension: B-FAST Inspector

Binary protocols no longer mean losing visibility in your browser. With the official **B-FAST Inspector** extension, you get the same inspection experience you enjoy with JSON:

- ⚡ **Auto-Detection:** Automatically intercepts and decodes `application/x-bfast` network traffic in DevTools.
- 🌳 **Interactive Tree View:** Explore parsed responses as collapsible, color-coded interactive trees.
- ⏱️ **Metrics & Savings:** Live breakdown of bandwidth reduction and decode latencies.
- 📸 **Social Proof Cards:** Generates sharable benchmark cards highlighting your speedups.

👉 **Install directly from the [Chrome Web Store](https://chromewebstore.google.com/detail/b-fast-inspector/nbjopcagmflkmgfppkeijcpbkobkgehp)**

## 🔗 Useful Links

- [Getting Started](getting_started.md) - Complete tutorial
- [Frontend](frontend.md) - TypeScript integration
- [Performance](performance.md) - Detailed technical analysis
- [Troubleshooting](troubleshooting.md) - Troubleshooting guide

## 📄 License

Distributed under the MIT License. See [LICENSE](https://github.com/marcelomarkus/b-fast/blob/main/LICENSE) for more information.
