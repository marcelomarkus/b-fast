"""
Comprehensive tests for B-FAST Auto-E2EE (`encrypt="auto"`) and explicit `key`
across FastAPI, Django, Django Ninja, Polars/Pandas/Arrow DataFrames,
Native Sockets, and MCP/FastMCP.
"""

import base64
import json
import socket

import pytest

import b_fast
from b_fast import (
    AuthenticationError,
    BFastDjangoMiddleware,
    BFastHttpResponse,
    BFastMiddleware,
    BFastRenderer,
    BFastResponse,
    BFastSessionManager,
    BFastSocketStreamer,
    BFastStreamDecoder,
    BFastStreamingHttpResponse,
    BFastStreamingResponse,
    bfast_tool,
    decode_dataframe,
    decode_mcp_resource,
    derive_shared_key,
    encode_dataframe,
    encode_mcp_resource,
    generate_key,
    generate_keypair,
    stream_mcp_tool_results,
    wrap_mcp_tool_output,
)
from b_fast.session import KEY_EXCHANGE_HEADER, SESSION_HEADER, extract_header


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(val: str) -> bytes:
    pad = "=" * ((4 - len(val) % 4) % 4)
    return base64.urlsafe_b64decode(val + pad)


def test_keypair_and_shared_key_derivation():
    c_priv, c_pub = generate_keypair()
    s_priv, s_pub = generate_keypair()

    assert len(c_priv) == 32 and len(c_pub) == 32
    assert len(s_priv) == 32 and len(s_pub) == 32

    k_client = derive_shared_key(c_priv, s_pub, is_initiator=True)
    k_server = derive_shared_key(s_priv, c_pub, is_initiator=False)

    assert len(k_client) == 32
    assert k_client == k_server

    # Role swap must produce a distinct domain-separated key
    k_wrong_role = derive_shared_key(s_priv, c_pub, is_initiator=True)
    assert k_wrong_role != k_client


def test_session_manager_eviction_and_lookup():
    mgr = BFastSessionManager(ttl_seconds=3600, max_sessions=2)
    c_priv, c_pub = generate_keypair()
    c_pub_b64 = _b64url_encode(c_pub)

    k1, _, sid1 = mgr.negotiate(c_pub_b64, None)
    k2, _, sid2 = mgr.negotiate(c_pub_b64, None)
    assert mgr.active_sessions == 2
    assert mgr.lookup_session(sid1) == k1
    assert mgr.lookup_session(sid2) == k2

    # 3rd session evicts oldest (sid1)
    k3, _, sid3 = mgr.negotiate(c_pub_b64, None)
    assert mgr.active_sessions == 2
    assert mgr.lookup_session(sid1) is None
    assert mgr.lookup_session(sid2) == k2
    assert mgr.lookup_session(sid3) == k3

    mgr.clear()
    assert mgr.active_sessions == 0


def test_extract_header_across_shapes():
    # 1. ASGI scope
    scope = {"type": "http", "headers": [(b"X-BFast-Session", b"abc123")]}
    assert extract_header(scope, "x-bfast-session") == "abc123"

    # 2. WSGI environ
    environ = {"HTTP_X_BFAST_KEY_EXCHANGE": "pubkey_xyz"}
    assert extract_header(environ, "x-bfast-key-exchange") == "pubkey_xyz"

    # 3. Plain dict & tuple sequence
    assert (
        extract_header({"Accept": "application/x-bfast"}, "accept")
        == "application/x-bfast"
    )
    assert extract_header([("X-BFast-Session", "s99")], "x-bfast-session") == "s99"


def test_fastapi_middleware_auto_e2ee_0rtt_resume_and_post():
    fastapi = pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient
    from pydantic import BaseModel

    app = fastapi.FastAPI()
    mgr = BFastSessionManager()
    app.add_middleware(
        BFastMiddleware, compress=True, encrypt="auto", session_manager=mgr
    )

    class TransferPayload(BaseModel):
        to_account: str
        amount: float

    @app.get("/ledger")
    def get_ledger():
        return {"account": "ACC-01", "balance": 99500.25}

    @app.post("/transfer")
    def create_transfer(tx: TransferPayload):
        return {"settled": True, "to": tx.to_account, "amount": tx.amount}

    client = TestClient(app)
    c_priv, c_pub = generate_keypair()
    c_pub_b64 = _b64url_encode(c_pub)

    # 1. Cold 0-RTT GET request
    resp1 = client.get(
        "/ledger",
        headers={
            "Accept": "application/x-bfast",
            KEY_EXCHANGE_HEADER: c_pub_b64,
        },
    )
    assert resp1.status_code == 200
    assert resp1.headers["content-type"] == "application/x-bfast"
    assert resp1.content[2] & 0x80 != 0  # Encrypted wire format

    s_pub_b64 = resp1.headers[KEY_EXCHANGE_HEADER]
    sid = resp1.headers[SESSION_HEADER]
    session_key = derive_shared_key(
        c_priv, _b64url_decode(s_pub_b64), is_initiator=True
    )

    decoded1 = b_fast.decode(resp1.content, key=session_key)
    assert decoded1 == {"account": "ACC-01", "balance": 99500.25}

    # 2. Cached session GET (no pubkey needed in response)
    resp2 = client.get(
        "/ledger",
        headers={
            "Accept": "application/x-bfast",
            KEY_EXCHANGE_HEADER: c_pub_b64,
            SESSION_HEADER: sid,
        },
    )
    assert resp2.status_code == 200
    assert KEY_EXCHANGE_HEADER not in resp2.headers
    assert resp2.headers[SESSION_HEADER] == sid
    assert b_fast.decode(resp2.content, key=session_key) == decoded1

    # 3. Bidirectional encrypted POST body -> Pydantic validation -> encrypted response
    enc_req_body = b_fast.encode(
        {"to_account": "ACC-99", "amount": 4200.50},
        key=session_key,
    )
    resp3 = client.post(
        "/transfer",
        content=enc_req_body,
        headers={
            "Accept": "application/x-bfast",
            "Content-Type": "application/x-bfast",
            SESSION_HEADER: sid,
        },
    )
    assert resp3.status_code == 200
    assert b_fast.decode(resp3.content, key=session_key) == {
        "settled": True,
        "to": "ACC-99",
        "amount": 4200.50,
    }

    # 4. Tampered encrypted POST body -> 401 Unauthorized
    bad_body = bytearray(enc_req_body)
    bad_body[-1] ^= 0xFF
    resp_bad = client.post(
        "/transfer",
        content=bytes(bad_body),
        headers={
            "Accept": "application/x-bfast",
            "Content-Type": "application/x-bfast",
            SESSION_HEADER: sid,
        },
    )
    assert resp_bad.status_code == 401


def test_fastapi_explicit_and_callable_key_and_responses():
    fastapi = pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    app = fastapi.FastAPI()
    tenant_keys = {"t1": generate_key(), "t2": generate_key()}

    @app.get("/auto-resp")
    def auto_resp():
        # No request object needed — negotiates directly from ASGI scope!
        return BFastResponse({"secret": "zero-boilerplate"}, encrypt="auto")

    @app.get("/tenant-resp")
    def tenant_resp():
        return BFastResponse(
            {"tenant_data": [10, 20, 30]},
            key=lambda scope: tenant_keys[extract_header(scope, "x-tenant-id")],
        )

    @app.get("/auto-stream")
    def auto_stream():
        def gen():
            for i in range(3):
                yield {"seq": i, "price": 100.0 + i}

        return BFastStreamingResponse(gen(), encrypt="auto")

    client = TestClient(app)
    c_priv, c_pub = generate_keypair()
    c_pub_b64 = _b64url_encode(c_pub)

    # 1. BFastResponse with encrypt="auto"
    r1 = client.get("/auto-resp", headers={KEY_EXCHANGE_HEADER: c_pub_b64})
    assert r1.status_code == 200
    k1 = derive_shared_key(
        c_priv, _b64url_decode(r1.headers[KEY_EXCHANGE_HEADER]), is_initiator=True
    )
    assert b_fast.decode(r1.content, key=k1) == {"secret": "zero-boilerplate"}

    # 2. BFastResponse with per-tenant callable key
    r2 = client.get("/tenant-resp", headers={"X-Tenant-Id": "t2"})
    assert r2.status_code == 200
    assert b_fast.decode(r2.content, key=tenant_keys["t2"]) == {
        "tenant_data": [10, 20, 30]
    }
    with pytest.raises(AuthenticationError):
        b_fast.decode(r2.content, key=tenant_keys["t1"])

    # 3. BFastStreamingResponse with encrypt="auto"
    r3 = client.get("/auto-stream", headers={KEY_EXCHANGE_HEADER: c_pub_b64})
    assert r3.status_code == 200
    k3 = derive_shared_key(
        c_priv, _b64url_decode(r3.headers[KEY_EXCHANGE_HEADER]), is_initiator=True
    )
    s_dec = BFastStreamDecoder(key=k3)
    frames = s_dec.feed(r3.content)
    assert frames == [
        {"seq": 0, "price": 100.0},
        {"seq": 1, "price": 101.0},
        {"seq": 2, "price": 102.0},
    ]


def test_django_middleware_and_responses_auto_and_explicit_key():
    pytest.importorskip("django")
    from django.http import HttpRequest, JsonResponse

    c_priv, c_pub = generate_keypair()
    c_pub_b64 = _b64url_encode(c_pub)
    mgr = BFastSessionManager()

    def view_fn(req: HttpRequest):
        if req.method == "POST":
            payload = json.loads(req.body)
            return JsonResponse({"echo": payload})
        return JsonResponse({"framework": "django", "secure": True})

    mw = BFastDjangoMiddleware(view_fn, encrypt="auto", session_manager=mgr)

    # 1. Auto-E2EE GET through BFastDjangoMiddleware
    req_get = HttpRequest()
    req_get.method = "GET"
    req_get.META = {
        "HTTP_ACCEPT": "application/x-bfast",
        "HTTP_X_BFAST_KEY_EXCHANGE": c_pub_b64,
    }
    resp_get = mw(req_get)
    assert resp_get.status_code == 200
    assert resp_get["Content-Type"] == "application/x-bfast"
    sid = resp_get[SESSION_HEADER]
    s_pub = _b64url_decode(resp_get[KEY_EXCHANGE_HEADER])
    s_key = derive_shared_key(c_priv, s_pub, is_initiator=True)
    assert b_fast.decode(resp_get.content, key=s_key) == {
        "framework": "django",
        "secure": True,
    }

    # 2. Encrypted POST through BFastDjangoMiddleware
    req_post = HttpRequest()
    req_post.method = "POST"
    req_post._body = b_fast.encode({"order_id": 777}, key=s_key)
    req_post.META = {
        "HTTP_ACCEPT": "application/x-bfast",
        "HTTP_CONTENT_TYPE": "application/x-bfast",
        "HTTP_X_BFAST_SESSION": sid,
    }
    resp_post = mw(req_post)
    assert resp_post.status_code == 200
    assert b_fast.decode(resp_post.content, key=s_key) == {"echo": {"order_id": 777}}

    # 3. Direct BFastHttpResponse & BFastStreamingHttpResponse with explicit key and auto
    static_key = generate_key()
    direct_resp = BFastHttpResponse({"direct": 1}, key=static_key)
    assert b_fast.decode(direct_resp.content, key=static_key) == {"direct": 1}

    stream_resp = BFastStreamingHttpResponse(
        [{"n": 1}, {"n": 2}],
        encrypt="auto",
        request=req_get,
    )
    s_key2 = derive_shared_key(
        c_priv, _b64url_decode(stream_resp[KEY_EXCHANGE_HEADER]), is_initiator=True
    )
    raw_stream = b"".join(stream_resp.streaming_content)
    assert BFastStreamDecoder(key=s_key2).feed(raw_stream) == [{"n": 1}, {"n": 2}]

    # 4. Django Ninja BFastRenderer with key
    pytest.importorskip("ninja")
    renderer = BFastRenderer(key=static_key)
    rendered = renderer.render(req_get, {"ninja": "encrypted"})
    assert b_fast.decode(rendered, key=static_key) == {"ninja": "encrypted"}


def test_encrypted_dataframes_polars_and_pandas():
    pl = pytest.importorskip("polars")
    pd = pytest.importorskip("pandas")

    key = generate_key()
    df_pl = pl.DataFrame(
        {
            "id": [1, 2, 3],
            "amount": [10.5, 25.0, 99.75],
            "currency": ["USD", "EUR", "BRL"],
        }
    )

    for orient in ("records", "columns", "split"):
        enc = encode_dataframe(df_pl, orient=orient, compress=True, key=key)
        assert enc[2] & 0x80 != 0
        with pytest.raises(AuthenticationError):
            decode_dataframe(enc, engine="polars")
        out_pl = decode_dataframe(enc, engine="polars", key=key)
        assert out_pl.to_dict(as_series=False) == df_pl.to_dict(as_series=False)

    df_pd = pd.DataFrame({"a": [10, 20], "b": ["x", "y"]})
    enc_pd = encode_dataframe(df_pd, orient="records", key=key)
    out_pd = decode_dataframe(enc_pd, engine="pandas", key=key)
    assert out_pd.to_dict(orient="records") == [
        {"a": 10, "b": "x"},
        {"a": 20, "b": "y"},
    ]


def test_encrypted_dataframes_pyarrow():
    pa = pytest.importorskip("pyarrow")
    key = generate_key()
    tbl_pa = pa.table({"k": [1, 2], "v": [3.5, 4.5]})
    enc_pa = encode_dataframe(tbl_pa, orient="columns", key=key)
    out_pa = decode_dataframe(enc_pa, engine="arrow", key=key)
    assert out_pa.to_pydict() == {"k": [1, 2], "v": [3.5, 4.5]}


def test_encrypted_native_socket_streamer():
    key = generate_key()
    s_write, s_read = socket.socketpair()
    records = [{"id": i, "price": i * 1.25} for i in range(25)]

    try:
        with BFastSocketStreamer(
            s_write, compress=True, native=True, key=key
        ) as streamer:
            streamer.stream(records)
        s_write.close()

        received = bytearray()
        while True:
            chunk = s_read.recv(4096)
            if not chunk:
                break
            received.extend(chunk)

        with pytest.raises(AuthenticationError):
            BFastStreamDecoder().feed(bytes(received))

        decoded = BFastStreamDecoder(key=key).feed(bytes(received))
        assert decoded == records
    finally:
        s_read.close()


def test_encrypted_mcp_and_fastmcp_helpers():
    key = generate_key()
    payload = [{"tool_row": 1, "secret_metric": 42.5}]

    # 1. encode_mcp_resource / decode_mcp_resource + @bfast_tool
    mcp_items = encode_mcp_resource(payload, key=key)
    with pytest.raises(AuthenticationError):
        decode_mcp_resource(mcp_items)
    assert decode_mcp_resource(mcp_items, key=key) == payload

    @bfast_tool(key=key)
    def get_secret_metrics():
        return {"revenue": 900000}

    tool_res = get_secret_metrics()
    assert decode_mcp_resource(tool_res, key=key) == {"revenue": 900000}

    # 2. wrap_mcp_tool_output & stream_mcp_tool_results
    single_frame = wrap_mcp_tool_output({"ok": True}, key=key)
    assert BFastStreamDecoder(key=key).feed(single_frame) == [{"ok": True}]

    stream_bytes = b"".join(stream_mcp_tool_results([{"a": 1}, {"a": 2}], key=key))
    assert BFastStreamDecoder(key=key).feed(stream_bytes) == [{"a": 1}, {"a": 2}]
