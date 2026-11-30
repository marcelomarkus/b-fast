import json
import shutil
import subprocess
from pathlib import Path

import pytest

from b_fast.streaming import BFastStreamEncoder

CLIENT_TS_DIST = Path(__file__).resolve().parents[1] / "client-ts" / "dist" / "index.js"


def test_cross_language_streaming_roundtrip(tmp_path):
    """End-to-end cross-language test: Python encodes stream -> TypeScript decodes stream."""
    if not shutil.which("node"):
        pytest.skip("Node.js is not available")
    if not CLIENT_TS_DIST.exists():
        pytest.skip(f"TypeScript client not compiled ({CLIENT_TS_DIST} missing)")
    encoder = BFastStreamEncoder()

    items = [
        {"id": 1, "name": "Alice", "tags": ["admin", "dev"], "active": True},
        {"id": 2, "name": "Bob", "tags": ["user"], "active": False},
        {"id": 3, "score": 98.6, "metadata": {"level": 5, "verified": True}},
    ]

    # Generate full stream in Python
    stream_chunks = list(encoder.encode_stream(items, compress=True))
    stream_file = tmp_path / "stream_data.bin"
    output_json_file = tmp_path / "decoded_output.json"

    with open(stream_file, "wb") as f:
        for chunk in stream_chunks:
            f.write(chunk)

    # Node.js script that reads the binary stream and writes decoded JSON
    node_script = f"""
    const fs = require('fs');
    const {{ BFastStreamDecoder }} = require('./client-ts/dist/index.js');

    const streamBytes = fs.readFileSync('{stream_file}');
    const decoder = new BFastStreamDecoder();
    const decoded = decoder.feed(new Uint8Array(streamBytes));
    fs.writeFileSync('{output_json_file}', JSON.stringify(decoded));
    """

    res = subprocess.run(
        ["node", "-e", node_script],
        capture_output=True,
        text=True,
    )
    assert res.returncode == 0, f"Node script failed: {res.stderr}"

    # Read back and compare
    with open(output_json_file) as f:
        decoded_from_ts = json.load(f)

    assert decoded_from_ts == items


def test_cross_language_ts_encode_python_decode(tmp_path):
    """End-to-end cross-language test: TypeScript encodes packet -> Python decodes packet."""
    if not shutil.which("node"):
        pytest.skip("Node.js is not available")
    if not CLIENT_TS_DIST.exists():
        pytest.skip(f"TypeScript client not compiled ({CLIENT_TS_DIST} missing)")

    from b_fast import BFast

    items = {
        "id": 42,
        "name": "Marcelo",
        "scores": [10.5, 20.5],
        "active": True,
        "role": "admin",
    }

    packet_file = tmp_path / "ts_packet.bin"

    node_script = f"""
    const fs = require('fs');
    const {{ BFastEncoder }} = require('./client-ts/dist/index.js');

    const data = {json.dumps(items)};
    const bytes = BFastEncoder.encode(data, {{ compress: true }});
    fs.writeFileSync('{packet_file}', bytes);
    """

    res = subprocess.run(
        ["node", "-e", node_script],
        capture_output=True,
        text=True,
    )
    assert res.returncode == 0, f"Node script failed: {res.stderr}"

    with open(packet_file, "rb") as f:
        raw_bytes = f.read()

    bf = BFast()
    decoded = bf.decode_packed(raw_bytes, decompress=True)
    assert decoded == items


def test_cross_language_arrow_to_bfast_table(tmp_path):
    """End-to-end cross-language test: Python encodes Polars DataFrame via Arrow C-ABI -> TypeScript BFastTable decodes into TypedArrays."""
    if not shutil.which("node"):
        pytest.skip("Node.js is not available")
    if not CLIENT_TS_DIST.exists():
        pytest.skip(f"TypeScript client not compiled ({CLIENT_TS_DIST} missing)")

    pl = pytest.importorskip("polars")
    from b_fast import BFast

    df = pl.DataFrame(
        {
            "id": [1, 2, 3, 4, 5],
            "price": [10.5, 20.25, 30.75, 40.0, 50.5],
            "volume": [100.0, 200.0, 300.0, 400.0, 500.0],
            "label": ["alpha", "beta", "gamma", "delta", "epsilon"],
            "active": [True, False, True, False, True],
        }
    )

    bf = BFast()
    binary_data = bf.encode_packed(df, compress=True)
    df_file = tmp_path / "arrow_df.bin"
    output_json_file = tmp_path / "table_output.json"

    with open(df_file, "wb") as f:
        f.write(binary_data)

    node_script = f"""
    const fs = require('fs');
    const {{ BFastTable }} = require('./client-ts/dist/table.js');

    const bytes = fs.readFileSync('{df_file}');
    const table = BFastTable.from(bytes);

    const priceArray = Array.from(table.getFloat64Array('price'));
    const volumeArray = Array.from(table.getFloat32Array('volume'));
    const labelArray = table.getStringArray('label');
    const activeArray = Array.from(table.getBooleanArray('active'));
    const echarts = table.toECharts(['price', 'volume']);

    const result = {{
        rowCount: table.rowCount,
        columnNames: table.columnNames,
        prices: priceArray,
        volumes: volumeArray,
        labels: labelArray,
        active: activeArray,
        echartsDimensions: echarts.dimensions,
        maxPrice: table.aggregate('price', 'max')
    }};

    fs.writeFileSync('{output_json_file}', JSON.stringify(result));
    table.free();
    """

    res = subprocess.run(
        ["node", "-e", node_script],
        capture_output=True,
        text=True,
    )
    assert res.returncode == 0, f"Node script failed: {res.stderr}"

    with open(output_json_file) as f:
        result = json.load(f)

    assert result["rowCount"] == 5
    assert result["columnNames"] == ["id", "price", "volume", "label", "active"]
    assert result["prices"] == [10.5, 20.25, 30.75, 40.0, 50.5]
    assert result["volumes"] == [100.0, 200.0, 300.0, 400.0, 500.0]
    assert result["labels"] == ["alpha", "beta", "gamma", "delta", "epsilon"]
    assert result["active"] == [1, 0, 1, 0, 1]
    assert result["echartsDimensions"] == ["price", "volume"]
    assert pytest.approx(result["maxPrice"]) == 50.5

