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


def test_cross_language_encrypted_wire_bidirectional(tmp_path):
    """Verify bidirectional Encrypted Wire parity: Python <-> Node.js TypeScript client."""
    if not shutil.which("node"):
        pytest.skip("Node.js is not available")
    if not CLIENT_TS_DIST.exists():
        pytest.skip(f"TypeScript client not compiled ({CLIENT_TS_DIST} missing)")

    import b_fast

    key = b_fast.generate_key()
    py_data = {
        "bank": "Federal Reserve",
        "wire_transfer_id": "WT-887192",
        "amount": 25000000.75,
        "authorized": True,
        "beneficiary": {"name": "Treasury", "routing": "011000015"},
    }

    # 1. Python encrypts -> written to file
    py_encrypted = b_fast.encode(py_data, key=key)
    py_enc_file = tmp_path / "py_encrypted.bin"
    ts_enc_file = tmp_path / "ts_encrypted.bin"
    output_json_file = tmp_path / "decoded_from_py.json"

    with open(py_enc_file, "wb") as f:
        f.write(py_encrypted)

    # 2. Node.js decodes Python's ciphertext, validates, and encrypts its own response
    node_script = f"""
    const fs = require('fs');
    const {{ BFastDecoder, BFastEncoder }} = require('./client-ts/dist/index.js');

    const key = Buffer.from('{key.hex()}', 'hex');
    const pyBytes = fs.readFileSync('{py_enc_file}');

    // Decode ciphertext from Python
    const decodedFromPy = BFastDecoder.decode(new Uint8Array(pyBytes), {{ key }});
    fs.writeFileSync('{output_json_file}', JSON.stringify(decodedFromPy));

    // TypeScript encrypts a response
    const tsData = {{
        status: 'CONFIRMED',
        acknowledgement_id: 'ACK-990011',
        settled_at: '2026-11-30T22:30:00Z',
        fees: 15.50
    }};
    const tsEncrypted = BFastEncoder.encode(tsData, {{ compress: true, key }});
    fs.writeFileSync('{ts_enc_file}', Buffer.from(tsEncrypted));
    """

    res = subprocess.run(
        ["node", "-e", node_script],
        capture_output=True,
        text=True,
    )
    assert res.returncode == 0, f"Node script failed: {res.stderr}"

    # Verify Node.js decrypted Python's payload accurately
    with open(output_json_file) as f:
        decoded_by_node = json.load(f)
    assert decoded_by_node == py_data

    # 3. Python decodes TypeScript's ciphertext
    with open(ts_enc_file, "rb") as f:
        ts_ciphertext = f.read()

    decoded_by_py = b_fast.decode(ts_ciphertext, key=key)
    assert decoded_by_py["status"] == "CONFIRMED"
    assert decoded_by_py["acknowledgement_id"] == "ACK-990011"
    assert decoded_by_py["fees"] == 15.50


def test_cross_language_auto_e2ee_0rtt_arrow_table_and_stream(tmp_path):
    """End-to-end 0-RTT Auto-E2EE handshake between TypeScript client and Rust/Python session manager,
    decrypting Arrow C-ABI DataFrames directly into BFastTable TypedArrays and streaming frames.
    """
    if not shutil.which("node"):
        pytest.skip("Node.js is not available")
    if not CLIENT_TS_DIST.exists():
        pytest.skip(f"TypeScript client not compiled ({CLIENT_TS_DIST} missing)")

    pl = pytest.importorskip("polars")
    import b_fast

    init_json = tmp_path / "client_init.json"
    resp_meta_json = tmp_path / "server_meta.json"
    enc_table_bin = tmp_path / "enc_arrow_table.bin"
    enc_stream_bin = tmp_path / "enc_stream.bin"
    result_json = tmp_path / "final_result.json"

    # Step 1: Node.js generates 0-RTT ephemeral client keypair via BFastClientSessionManager
    step1_node = f"""
    const fs = require('fs');
    const {{ generateKeyPair }} = require('./client-ts/dist/index.js');
    const {{ base64UrlEncode }} = require('./client-ts/dist/crypto.js');

    const kp = generateKeyPair();
    fs.writeFileSync('{init_json}', JSON.stringify({{
        privHex: Buffer.from(kp.privateKey).toString('hex'),
        pubB64: base64UrlEncode(kp.publicKey),
    }}));
    """
    r1 = subprocess.run(["node", "-e", step1_node], capture_output=True, text=True)
    assert r1.returncode == 0, f"Node step1 failed: {r1.stderr}"

    client_init = json.loads(init_json.read_text())

    # Step 2: Python BFastSessionManager negotiates 0-RTT session, encrypts Arrow DataFrame & Stream
    mgr = b_fast.BFastSessionManager()
    negotiated = mgr.negotiate(client_init["pubB64"], None)
    assert negotiated is not None
    server_key, server_pub_b64, session_id = negotiated

    df = pl.DataFrame(
        {
            "id": [1, 2, 3],
            "price": [105.5, 210.25, 315.75],
            "symbol": ["AAPL", "NVDA", "MSFT"],
        }
    )
    enc_df_bytes = b_fast.encode_dataframe(
        df, orient="records", compress=True, key=server_key
    )
    enc_table_bin.write_bytes(enc_df_bytes)

    stream_enc = b_fast.BFastStreamEncoder(key=server_key)
    stream_bytes = b"".join(
        stream_enc.encode_stream([{"tick": 1, "v": 10}, {"tick": 2, "v": 20}])
    )
    enc_stream_bin.write_bytes(stream_bytes)

    resp_meta_json.write_text(
        json.dumps({"serverPubB64": server_pub_b64, "sessionId": session_id})
    )

    # Step 3: Node.js derives identical session key and decodes into BFastTable + Worker + StreamDecoder
    step3_node = f"""
    const fs = require('fs');
    const {{
        BFastTable,
        BFastStreamDecoder,
        deriveSharedKey,
    }} = require('./client-ts/dist/index.js');
    const {{ base64UrlDecode }} = require('./client-ts/dist/crypto.js');
    const {{ decodeInWorker, terminateSharedWorkerPool }} = require('./client-ts/dist/worker.js');

    (async () => {{
        const init = JSON.parse(fs.readFileSync('{init_json}', 'utf8'));
        const meta = JSON.parse(fs.readFileSync('{resp_meta_json}', 'utf8'));
        const clientPriv = Uint8Array.from(Buffer.from(init.privHex, 'hex'));
        const serverPub = base64UrlDecode(meta.serverPubB64);

        const clientKey = deriveSharedKey(clientPriv, serverPub, true);

        const tableBytes = new Uint8Array(fs.readFileSync('{enc_table_bin}'));
        const table = BFastTable.from(tableBytes, {{ key: clientKey }});
        const prices = Array.from(table.getFloat64Array('price'));
        const rowCount = table.rowCount;
        table.free();

        const workerRows = await decodeInWorker(
            new Uint8Array(fs.readFileSync('{enc_table_bin}')),
            {{ key: clientKey }}
        );

        const sDec = new BFastStreamDecoder({{ key: clientKey }});
        const streamItems = sDec.feed(new Uint8Array(fs.readFileSync('{enc_stream_bin}')));

        terminateSharedWorkerPool();
        fs.writeFileSync('{result_json}', JSON.stringify({{
            rowCount,
            prices,
            workerRows,
            streamItems,
        }}));
    }})().catch(err => {{
        console.error(err);
        process.exit(1);
    }});
    """
    r3 = subprocess.run(["node", "-e", step3_node], capture_output=True, text=True)
    assert r3.returncode == 0, f"Node step3 failed: {r3.stderr}"

    final_res = json.loads(result_json.read_text())
    assert final_res["rowCount"] == 3
    assert final_res["prices"] == [105.5, 210.25, 315.75]
    assert len(final_res["workerRows"]) == 3
    assert final_res["workerRows"][1]["symbol"] == "NVDA"
    assert final_res["streamItems"] == [{"tick": 1, "v": 10}, {"tick": 2, "v": 20}]
