# Changelog

All notable changes to this project will be documented in this file.

## [1.15.0] - 2026-12-01

### 🚀 Features & Enhancements
- **Zero-Config Automatic E2EE (`encrypt="auto"`)**: Automatic ephemeral session negotiation enabling 1-line application-layer end-to-end encryption (`app.add_middleware(BFastMiddleware, encrypt="auto")` + `import 'bfast-client/auto'`) with zero manual key distribution and automatic session resumption.
- **Framework-Agnostic Session Negotiator (`BFastSessionManager`)**: Native Rust session manager and `resolve_encryption_context()` helper supporting both `encrypt="auto"` and static or per-request `key=callable(req)` across any Python web framework.
- **Bidirectional Encrypted Request Bodies**: Transparent decoding and decryption of incoming `application/x-bfast` request bodies (`POST`/`PUT`/`PATCH`) in `BFastMiddleware` and `BFastDjangoMiddleware` directly into standard Pydantic/JSON handlers.
- **Django & Django Ninja Full Parity (`BFastDjangoMiddleware`)**: Added native Django middleware alongside `encrypt="auto"` and `key` support in `BFastRenderer`, `BFastHttpResponse`, and `BFastStreamingHttpResponse`.
- **Encrypted DataFrames, Sockets & MCP**: Extended `key` support to `encode_dataframe` / `decode_dataframe` (including the zero-copy Arrow C Data Interface path), `BFastSocketStreamer` / `BFastNativeSender`, `encode_mcp_resource` / `decode_mcp_resource`, `FastMCPBFast`, `@bfast_tool`, and `@bfast_resource`.
- **Universal TypeScript Ecosystem Support (`bfast-client`)**: Added Auto-E2EE and `key` support across `bfast-client/auto` (`configureBFastAuto`), `bfastFetch`, new `bfastStreamFetch`, off-main-thread Web Workers (`bfastFetchWorker`, `decodeInWorker`), and WebGL columnar tables (`BFastTable.from(buffer, { key })`, `BFastTable.fetch`).

## [1.14.0] - 2026-11-30

### 🚀 Features & Enhancements
- **Application-Layer End-to-End Encryption (Encrypted Wire / The Blind Proxy Paradigm)**: Native authenticated encryption providing end-to-end security between backend services and client browsers/workers, immune to internal VPC MITM attacks or edge proxy inspection.
- **Zero-Regression Fast Path**: 0.00% performance overhead on the standard unencrypted path (`key=None`), preserving raw serialization speed.
- **Authenticated Anti-Tampering**: Cryptographic integrity verification rejecting any modified or corrupted payload immediately before decoding.
- **Streaming Encryption**: Frame-level encryption support for streaming responses and WebSockets in `BFastStreamEncoder` and `BFastStreamDecoder`.
- **Universal TypeScript Support**: Out-of-the-box support across Node.js, Browsers, and Web Workers with zero external dependencies.
- **Client & Web Framework Integration**: Transparent decryption and key support in `bfastFetch({ decryptKey, encryptKey })`, `BFastDecoder.decode({ key })`, `BFastResponse`, and `BFastStreamingResponse`.
- **Cross-Language Validation**: Comprehensive test suite including bidirectional cross-language streaming encryption (Python ⇄ Node.js) and tamper-proofing rejection tests.
- **Documentation**: Added dedicated Encrypted Wire security guide and streaming documentation in English and Portuguese covering the Blind Proxy Paradigm.

## [1.13.0] - 2026-11-30

### 🚀 Features & Enhancements
- **Apache Arrow C Data Interface Zero-Copy Streaming (`src/arrow.rs`)**: Direct C-ABI streaming serialization from Polars, DuckDB, and PyArrow (`ArrowSchema`, `ArrowArray`, `ArrowArrayStream`) into B-FAST without intermediate Python dictionary allocations (`to_dicts()` bypass). Delivers **104.6x faster serialization** than `to_dicts()` and **122.6x faster** than `orjson`, processing up to **28.6M rows/s (~2.97 GB/s)**.
- **Adaptive Buffer Coalescing & Multiplatform Vector Socket Transport**: Added contiguous buffer coalescing in `BFastStreamEncoder` to aggregate micro-frames into 64KB network blocks with zero heap allocations, eliminating ASGI loop overhead and TCP fragmentation. Includes native scatter-gather vectorization (`vmsplice`/`splice` on Linux, `write_vectored`/`WSASend` on Windows, `writev`/`sendmsg` on macOS).
- **BFastTable Columnar Engine for Web & WebGL (`bfast-client/table`)**: Expanded TypeScript client with zero-GC columnar decoding directly into contiguous `TypedArrays` (`Float64Array`, `Float32Array`, `BigInt64Array`, `Int32Array`, `Uint32Array`, `Uint8Array`).
- **Native WebGL / GPU Visualization Adapters**: Added out-of-the-box zero-copy export to Apache ECharts (`toECharts()`), Deck.gl (`toDeckGL()`), and Plotly.js (`toPlotly()`).
- **Streaming Chunks Assembly**: Added `append()` and `BFastTable.concat()` for seamless incremental streaming ingestion without UI stutter.
- **Null & Validity Bitmaps**: Direct validity bitmap support (`getValidityBitmap`) and bounds-checked null detection (`isNull`).
- **End-to-End Integration Examples**: Added FastAPI + Polars streaming server and TypeScript consumer examples in `examples/`.
- **Cross-Language Integration Tests**: Added full cross-language test (`test_cross_language_arrow_to_bfast_table`) verifying Python Arrow encoding directly decoded into TypeScript `BFastTable` with TypedArrays.

## [1.12.0] - 2026-11-26

### 🚀 Features & Enhancements
- **Web Worker Off-Main-Thread Decoding (`bfast-client/worker`)**: Added native Web Worker and background thread decoding support for `bfast-client` in browsers and Node.js (`worker_threads`).
- **Transparent Worker Fetch (`bfastFetchWorker`)**: Automatically downloads and decodes massive B-FAST binary payloads off the main UI thread with zero-stall memory transfer, keeping the browser UI completely fluid at 60–120+ FPS.
- **Worker Buffer Decoding (`decodeInWorker`)**: Offloads pre-fetched binary payloads directly to a dedicated background Web Worker.
- **Scalable Concurrency (`BFastWorkerPool`)**: Added pool management with round-robin dispatch for multi-stream, GIS tile rendering, or high-frequency real-time dashboard applications.
- **Frontend Documentation**: Added comprehensive guides and TypeScript examples in English and Portuguese documentation.

## [1.11.0] - 2026-11-25

### 🚀 Features & Enhancements
- **Transparent Frontend Auto-Client (`bfast-client/auto`)**: Added zero-config monkey-patching for `fetch` in browsers and Node.js. Automatically attaches `Accept: application/x-bfast, */*` and transparently decodes binary B-FAST payloads via `.json()` while preserving native fallback for standard JSON responses.
- **Top-Level Python Convenience APIs**: Added `b_fast.encode(data, compress=True)` and `b_fast.decode(data)` top-level functional interfaces for clean and idiomatic serialization without needing to instantiate `BFast` or import internal handlers.
- **FastAPI Telemetry Header**: Added `x-bfast-original-length` response header in `BFastMiddleware` allowing clients and telemetry tools to compute exact compression ratios and bandwidth savings without re-decoding.
- **B-FAST Inspector DevTools Integration**: Documented and integrated the official Chrome Web Store DevTools extension (`b-fast-inspector`) for inspecting binary network requests and visualizing wire savings.
- **Google Protocol Buffers Benchmarking**: Added comprehensive benchmark suite comparing B-FAST against Google Protobuf (`benchmarks/bench_protobuf.py`), highlighting throughput and payload efficiency.

### 🎨 Branding & Documentation
- **Visual Identity & Vector Branding**: Added official animated vector logos (`bfast-white.svg`, `bfast-black.svg`) with dark/light mode responsive support.
- **Benchmark Visualization Suite**: Redesigned 6-panel high-resolution benchmark visualization aligned with the official B-FAST brand palette (`#FACC15` / `#F59E0B`).
- **Compliance**: Added `PRIVACY.md` for Chrome Web Store compliance.
- **CI / CodSpeed Runner Pin**: Pinned CodSpeed workflow to `ubuntu-24.04` to ensure stable benchmark execution.

## [1.10.0] - 2026-10-21

### 🚀 Features & Enhancements
- **Lazy Deserialization**: Added `BFastLazyView` for on-demand indexed access and payload slicing.
- **Batch Processing**: Performance improvements for batch serialization of models and dictionary records.
- **TypeScript Client**: Added `BFastTable` columnar support in `bfast-client`.
- **Native Transport**: Added socket transport helpers in `b_fast.native`.

## [1.9.0] - 2026-10-14

### ⚡ Rust Core Performance & PyO3 Bound API
- **PyO3 0.23 Upgrade**: Upgraded `pyo3` and companion `numpy` crate to version `0.23`.
- **Bound API Migration**: Fully migrated Rust engine (`BFast`, `BFastParser`, `BFastStreamEncoder`) to use `Bound<'py, T>` smart pointers, eliminating atomic refcount manipulation (`Py_INCREF`/`Py_DECREF`) across all serialization and deserialization loops.
- **Inlined Traversal**: Enhanced inlining in list, dict, and Pydantic batch encoders.
- **Direct PyInt Usage**: Replaced deprecated `PyLong` with `PyInt` across primitive types.

### 🌐 Frontend WebAssembly Engine (`client-ts`)
- **Direct WebAssembly B-FAST Decoding**: Implemented native WASM decoding core (`wasmDecode`) compiled from Rust, enabling direct binary parsing with precomputed string-table resolution.
- **Parallel Chunk Decompression in WASM**: Added `wasmDecompressParallel` directly in WebAssembly, delivering a 2.3x speedup on large parallel-compressed payloads by eliminating intermediate JavaScript array slicing and buffer concatenation.
- **Seamless Fast-Path & Fallback**: Native WASM acceleration integrates into `BFastDecoder.decode` with automatic fallback to `BFastParser` for extended types (Date, Uint8Array, Float64Array).


## [1.8.0] - 2026-10-14

### 🔄 Python Version Support & Modernization
- **Python Support**: Dropped end-of-life Python 3.8 and 3.9 support. Minimum supported version is now **Python 3.10+**.
- **Forward Compatibility**: Added support classifiers and testing baseline for Python 3.10, 3.11, 3.12, 3.13, 3.14, and 3.15.
- **PyO3 abi3**: Upgraded Rust PyO3 ABI3 stable target feature to `abi3-py310`.
- **Tooling**: Updated Black and Ruff target versions to `py310`.
- **Cleaned Dependencies**: Removed redundant environment markers for `python_version >= '3.10'` in optional dependencies.

## [1.4.0] - 2026-09-21

### 🚀 Features
- **Streamable HTTP Protocol**: Implemented continuous binary streaming specification (`application/x-bfast-stream`) with length-prefixed framing, Little-Endian headers, and end-of-stream signaling.
- **Rust Streaming Core**: Added high-performance state-machine based streaming decoder (`BFastStreamDecoder`) and encoder (`BFastStreamEncoder`) in Rust.
- **FastAPI / Starlette Integration**: Added `BFastStreamingResponse` supporting sync and async generators (`Generator`, `AsyncGenerator`) over HTTP/1.1 chunked and HTTP/2/3 streams.
- **Model Context Protocol (MCP) Support**: Added helpers for MCP Streamable HTTP transport (`wrap_mcp_tool_output`, `stream_mcp_tool_results`, `stream_mcp_async_tool_results`, `is_bfast_stream_requested`).
- **TypeScript Streaming Client**: Added `BFastStreamDecoder` and `readBFastStream` in `bfast-client` with full support for browser `ReadableStream` and Node.js streams.

## [1.3.0] - 2026-07-02

### 🚀 Features
- **Rust-powered Decoder**: Ported B-FAST decoding logic to Rust (`decode_packed`), replacing the pure-Python implementation and achieving ultra-fast parsing of binary payloads.
- **Parallel Decompression**: Rayon-powered multi-threaded block decompression for large chunk-compressed payloads.

### 🔧 Fixes
- **Rayon Thread Safety**: Reverted the custom global `PyMemAllocator` to Rust's thread-safe system allocator to prevent segmentation faults during parallel compression/decompression.
- **Input Validation**: Added recursion limits and buffer size checks to the Rust parser to prevent stack overflows and out-of-memory errors on malformed payloads.

## [1.2.1] - 2026-04-24

### 🚀 Features
- **Built-in FastAPI Response**: Added `BFastResponse` directly to the `b_fast` package for easier integration.
- **Improved Type Support**: Better handling of `BFastError` and updated `BFastResponse` to use built-in encoder.

### 🔧 Fixes
- **Module Visibility**: Fixed `ModuleNotFoundError`/`ImportError` when using the library in external projects by correctly exporting `BFast` in `__init__.py`.
- **Typings Organization**: Moved and renamed `.pyi` file to `python/b_fast/_b_fast.pyi` to ensure correct recognition by IDEs and type checkers after installation.
- **FastAPI Dependency**: Updated `README` to recommend installation with `[fastapi]` extra for projects using FastAPI.

### 📚 Documentation
- Updated `README` with simplified FastAPI usage example.
- Fixed installation instructions for better clarity.

## [1.1.0] - 2026-02-07

### 🚀 Features
- **Extended Type Support**: datetime, date, time, UUID, Decimal, Enum, tuple, set, frozenset, bytes, bytearray
- **Type Preservation**: Special tags (0xD1-0xD5) for native type preservation
- **Parallel LZ4 Compression**: Multi-threaded compression for payloads >1MB
- **Custom Allocator**: Allocator for optimized memory management

### ⚡ Performance
- **1.7x faster** than orjson for simple objects (4.83ms vs 8.19ms)
- **5.7x faster** than orjson on 100 Mbps networks (16.1ms vs 91.7ms round-trip)
- **14x faster** than orjson for NumPy arrays
- **89% payload reduction** with LZ4 compression
- Memory allocation improvements and buffer pre-allocation
- Optimized type checking and recursion depth protection

### 🧪 Testing
- Added 25 comprehensive tests (100% passing)
- Integration tests for type preservation
- Python → TypeScript type preservation tests
- Benchmarks for all extended types

### 📚 Documentation
- Translated README to English
- Added project philosophy and messaging
- Updated all benchmarks with latest results
- Added "Recommended" badge to FastAPI integration
- Added `uv` installation option
- Fixed multilingual docs structure

### 🔧 Technical
- TypeScript client updated with type decoders
- Code formatted with black and ruff
- Improved error handling and validation

## [1.0.7] - 2026-02-04

### 📚 Documentation
- **MAJOR**: Added multilingual documentation (English + Portuguese)
- Created comprehensive Portuguese documentation with all sections
- Added language selector similar to FastAPI docs
- Improved English documentation with updated benchmarks
- Added build script for multilingual documentation deployment

### 🌐 Internationalization
- Complete Portuguese translation of all documentation pages
- Organized documentation structure: `/` (English) and `/pt/` (Portuguese)
- Language switcher in navigation header
- Localized navigation menus and content

### 📁 Documentation Structure
- `docs/` - English documentation (default)
- `docs/pt/` - Portuguese documentation
- `build_docs.sh` - Automated build script for both languages
- Updated MkDocs configuration for better navigation

### 🔧 Technical Improvements
- Enhanced MkDocs theme with better navigation features
- Added proper language metadata for SEO
- Improved documentation build process
- Better organization of multilingual content

## [1.0.6] - 2026-02-04

### 🚀 Performance Improvements
- **MAJOR**: Achieved 2.3x speedup vs JSON for Pydantic serialization (4.41ms for 10k objects)
- **MAJOR**: 78.7% payload reduction with built-in LZ4 compression (252KB vs 1.18MB)
- **MAJOR**: 4.0x faster than JSON in round-trip tests on 100 Mbps networks
- **MAJOR**: 148x speedup for NumPy arrays vs JSON

### ✨ New Features
- Round-trip performance testing with network simulation
- Real-world benchmark scenarios (100 Mbps, 1 Gbps, 10 Gbps)
- Comprehensive performance documentation
- Organized benchmark suite in `/benchmarks` folder

### 🔧 Technical Optimizations
- SIMD batch processing for homogeneous data structures
- Cache-aligned memory operations (64-byte alignment)
- Branch prediction hints for common data types
- Unrolled loops for 5-field Pydantic objects (User model)
- Hash-based string ID caching (64-entry cache)
- Direct memory access with unsafe operations
- Zero-copy NumPy array serialization
- Page-aligned memory allocation for better performance

### 📊 Benchmark Results
- **Serialization**: 4.41ms (2.3x faster than JSON)
- **With Compression**: 5.11ms (2.0x faster than JSON, 78.7% smaller)
- **NumPy Arrays**: 148x faster than JSON, 11x faster than orjson
- **Round-trip (100 Mbps)**: 28.3ms vs 114.3ms JSON (4.0x faster)
- **Round-trip (1 Gbps)**: 10.2ms vs 29.3ms JSON (2.9x faster)
- **Round-trip (10 Gbps)**: 8.4ms vs 8.3ms orjson (competitive)

### 🎯 Use Cases Clarified
- Mobile and IoT applications (bandwidth-constrained)
- Data pipelines with NumPy arrays (148x speedup)
- Storage and caching systems (78.7% size reduction)
- APIs serving over slower networks (4x improvement)

### 📚 Documentation
- Added comprehensive performance analysis (`docs/performance.md`)
- Added troubleshooting guide (`docs/troubleshooting.md`)
- Updated README with real benchmark results
- Organized benchmark files in dedicated folder

## [1.0.5] - 2026-02-03

### 📚 Documentation
- Added comprehensive documentation site
- Updated README with installation and usage examples
- Added TypeScript client documentation

## [1.0.4] - 2026-02-02

### 🔧 Initial Implementation
- Core B-FAST binary protocol implementation
- Rust backend with PyO3 bindings
- TypeScript client library
- Basic compression support
- Pydantic native serialization
