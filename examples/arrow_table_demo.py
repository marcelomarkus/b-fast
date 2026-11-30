"""
B-FAST: Arrow C Data Interface & BFastTable Integration Demo.

Demonstrates zero-copy DataFrame serialization from Polars/Arrow in Python,
served via FastAPI, and consumed directly into TypedArrays on the frontend
using BFastTable (WebGL/GPU ready).

Run standalone:
    python examples/arrow_table_demo.py

Run FastAPI server:
    uvicorn examples.arrow_table_demo:app --reload --port 8000
"""

import time
from collections.abc import Generator
from datetime import datetime, timezone

import polars as pl
from fastapi import FastAPI, Response

import b_fast
from b_fast import BFastStreamingResponse

app = FastAPI(title="B-FAST Arrow C Data & Columnar Table Demo")


def generate_timeseries_df(n_rows: int = 100_000) -> pl.DataFrame:
    """Generate high-frequency financial time-series DataFrame using Polars."""
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    return pl.DataFrame(
        {
            "timestamp": [now_ms + (i * 100) for i in range(n_rows)],
            "price": [100.0 + (i * 0.05) + ((i % 17) * 0.12) for i in range(n_rows)],
            "volume": [float((i * 37) % 5000 + 100) for i in range(n_rows)],
            "trades": [int((i * 3) % 50 + 1) for i in range(n_rows)],
            "symbol": ["BTC-USD" if i % 2 == 0 else "ETH-USD" for i in range(n_rows)],
            "is_buy": [i % 3 != 0 for i in range(n_rows)],
        }
    )


# -------------------------------------------------------------------
# 1. Full DataFrame Endpoint (Zero-Copy Arrow C Data)
# -------------------------------------------------------------------
@app.get("/api/analytics/timeseries")
def get_timeseries_dataframe() -> Response:
    """
    Serializes 100,000 rows directly from Polars via Arrow C Data Interface.
    Zero Python dictionary allocations (`to_dicts()` bypass).
    """
    df = generate_timeseries_df(100_000)
    encoder = b_fast.BFast()

    # Direct Arrow C Data Interface zero-copy serialization
    binary_data = encoder.encode_packed(df, compress=True)

    return Response(
        content=binary_data,
        media_type="application/x-bfast",
        headers={
            "X-Row-Count": str(len(df)),
            "X-Byte-Length": str(len(binary_data)),
        },
    )


# -------------------------------------------------------------------
# 2. Streaming Chunks Endpoint (Chunked Arrow Batches)
# -------------------------------------------------------------------
@app.get("/api/analytics/stream")
def stream_timeseries_chunks() -> BFastStreamingResponse:
    """
    Streams consecutive DataFrame chunks (10,000 rows each) over HTTP streaming.
    The client can accumulate these chunks via `BFastTable.append()` or `BFastTable.concat()`.
    """

    def generate_chunks() -> Generator[bytes, None, None]:
        encoder = b_fast.BFast()
        for _ in range(5):
            chunk_df = generate_timeseries_df(10_000)
            encoded_chunk = encoder.encode_packed(chunk_df, compress=True)
            yield encoded_chunk

    return BFastStreamingResponse(generate_chunks())


# -------------------------------------------------------------------
# Standalone CLI Verification & Benchmark
# -------------------------------------------------------------------
if __name__ == "__main__":
    import sys

    if "--serve" in sys.argv:
        import uvicorn

        print("🚀 Starting B-FAST Arrow demo server on http://127.0.0.1:8000...")
        uvicorn.run(
            "examples.arrow_table_demo:app", host="127.0.0.1", port=8000, reload=True
        )
    else:
        print("=" * 70)
        print("⚡ B-FAST Arrow C Data Interface Standalone Benchmark")
        print("=" * 70)

        n = 200_000
        print(f"📊 Generating Polars DataFrame with {n:,} rows...")
        df = generate_timeseries_df(n)

        encoder = b_fast.BFast()

        # Benchmark B-FAST Arrow C Data serialization
        start = time.perf_counter()
        binary = encoder.encode_packed(df, compress=True)
        dur_ms = (time.perf_counter() - start) * 1000

        print("\n✅ Results:")
        print(f"   • Rows processed:     {n:,}")
        print(f"   • Encode time:        {dur_ms:.2f} ms")
        print(f"   • Throughput:         {(n / dur_ms * 1000):,.0f} rows/second")
        print(f"   • Binary payload:     {len(binary) / (1024 * 1024):.2f} MB")
        print(f"   • Bytes per row:      {len(binary) / n:.1f} bytes")

        print("\n🌐 To run the FastAPI + BFastTable integration server:")
        print("   uvicorn examples.arrow_table_demo:app --reload --port 8000")
        print("=" * 70)
