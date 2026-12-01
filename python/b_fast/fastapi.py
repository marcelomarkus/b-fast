"""
FastAPI and Starlette integrations for B-FAST.

Provides:
- BFastMiddleware: Transparent Content Negotiation ASGI middleware supporting
  automatic binary serialization, bidirectional request decoding, and optional
  or zero-config E2EE (`encrypt="auto"` or `key=...`).
- BFastResponse: FastAPI/Starlette response class for explicit B-FAST binary endpoints.
- BFastStreamingResponse: FastAPI/Starlette response class for framed binary streaming.
- is_bfast_requested: Helper function to inspect the Accept header.
"""

import json
from collections.abc import Callable, Sequence
from datetime import date, datetime, time
from decimal import Decimal
from typing import Any
from uuid import UUID

from .integration import BFastResponse, BFastStreamingResponse, _append_e2ee_raw_headers
from .session import (
    EXPOSED_BFAST_HEADERS,
    BFastSessionManager,
    extract_header,
    merge_expose_headers,
    resolve_encryption_context,
    resolve_request_decryption_key,
)

DEFAULT_ACCEPTED_MEDIA_TYPES: tuple[str, ...] = (
    "application/x-bfast",
    "application/vnd.bfast",
)

HANDSHAKE_ONLY_HEADER = "x-bfast-handshake-only"

__all__ = [
    "BFastMiddleware",
    "BFastResponse",
    "BFastStreamingResponse",
    "is_bfast_requested",
    "DEFAULT_ACCEPTED_MEDIA_TYPES",
]


def _json_default(obj: Any) -> Any:
    if isinstance(obj, (datetime, date, time)):
        return obj.isoformat()
    if isinstance(obj, UUID):
        return str(obj)
    if isinstance(obj, Decimal):
        return float(obj)
    if hasattr(obj, "tolist"):
        return obj.tolist()
    raise TypeError(f"Object of type {type(obj).__name__} is not JSON serializable")


def is_bfast_requested(
    headers_or_scope: Any,
    accepted_types: Sequence[str] = DEFAULT_ACCEPTED_MEDIA_TYPES,
) -> bool:
    """
    Check if the client requested B-FAST in the HTTP Accept header.

    Supports:
    - Starlette/FastAPI Request or Headers object
    - Django HttpRequest / WSGI environ
    - Mapping/dict of headers
    - Raw ASGI scope dictionary
    - Sequence of (bytes/str, bytes/str) header tuples
    """
    accept_val = (extract_header(headers_or_scope, "accept") or "").lower()
    for target in accepted_types:
        if target.lower() in accept_val:
            return True
    return False


def _is_bfast_content_type(headers_or_scope: Any) -> bool:
    ct = (extract_header(headers_or_scope, "content-type") or "").lower()
    return "application/x-bfast" in ct or "application/vnd.bfast" in ct


class BFastMiddleware:
    """
    Transparent Content Negotiation & Auto-E2EE ASGI middleware for FastAPI and Starlette.

    Features:
    - Converts outgoing `application/json` responses into B-FAST binary when the client
      sends `Accept: application/x-bfast`.
    - Decodes incoming `Content-Type: application/x-bfast` request bodies (both standard
      and encrypted) into JSON transparently so standard Pydantic routes work untouched.
    - Supports zero-config ephemeral E2EE (`encrypt="auto"`) as well as explicit static
      or per-request keys (`key=bytes` or `key=callable(scope)`).

    Usage:
        ```python
        from fastapi import FastAPI
        from b_fast.fastapi import BFastMiddleware

        app = FastAPI()
        app.add_middleware(BFastMiddleware, compress=True, encrypt="auto")
        ```
    """

    def __init__(
        self,
        app: Any,
        compress: bool = True,
        accepted_media_types: Sequence[str] | None = None,
        media_type: str = "application/x-bfast",
        encrypt: bool | str = False,
        key: bytes | Callable[[Any], bytes | None] | None = None,
        session_manager: BFastSessionManager | None = None,
    ) -> None:
        self.app = app
        self.compress = compress
        self.accepted_media_types = (
            tuple(accepted_media_types)
            if accepted_media_types is not None
            else DEFAULT_ACCEPTED_MEDIA_TYPES
        )
        self.media_type = media_type
        self.encrypt = encrypt
        self.key = key
        self.session_manager = session_manager
        self._encoder: Any | None = None

    def _get_encoder(self) -> Any:
        if self._encoder is None:
            from ._b_fast import BFast

            self._encoder = BFast()
        return self._encoder

    async def __call__(
        self,
        scope: dict[str, Any],
        receive: Callable[..., Any],
        send: Callable[..., Any],
    ) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        # 1. Lightweight 0-RTT session handshake probe (for cold encrypted POSTs)
        if self.encrypt and extract_header(scope, HANDSHAKE_ONLY_HEADER) == "1":
            _, e2ee_headers = resolve_encryption_context(
                scope,
                encrypt=self.encrypt,
                key=self.key,
                session_manager=self.session_manager,
            )
            raw_headers = _append_e2ee_raw_headers([], e2ee_headers)
            await send(
                {
                    "type": "http.response.start",
                    "status": 204,
                    "headers": raw_headers,
                }
            )
            await send({"type": "http.response.body", "body": b"", "more_body": False})
            return

        active_key: bytes | None = None
        e2ee_headers: dict[str, str] = {}
        key_resolved = False

        # 2. Transparent incoming B-FAST request body decoding (+ decryption if encrypted)
        effective_scope = scope
        effective_receive = receive

        if _is_bfast_content_type(scope):
            req_chunks: list[bytes] = []
            while True:
                msg = await receive()
                msg_type = msg.get("type")
                if msg_type == "http.disconnect":
                    return
                if msg_type == "http.request":
                    chunk = msg.get("body", b"")
                    if chunk:
                        req_chunks.append(chunk)
                    if not msg.get("more_body", False):
                        break

            raw_req_body = b"".join(req_chunks)
            if raw_req_body:
                from ._b_fast import AuthenticationError

                dec_key, dec_headers = resolve_request_decryption_key(
                    scope,
                    encrypt=self.encrypt,
                    key=self.key,
                    session_manager=self.session_manager,
                )
                if dec_key is not None:
                    active_key = dec_key
                    e2ee_headers.update(dec_headers)
                    key_resolved = True

                try:
                    encoder = self._get_encoder()
                    # Check if payload is encrypted or unencrypted
                    is_enc = (
                        len(raw_req_body) >= 4
                        and raw_req_body[:2] == b"BF"
                        and (raw_req_body[2] & 0x80) != 0
                    )
                    decoded_obj = encoder.decode_packed(
                        raw_req_body,
                        decompress=True,
                        key=dec_key if is_enc else None,
                    )
                    json_bytes = json.dumps(decoded_obj, default=_json_default).encode(
                        "utf-8"
                    )
                except AuthenticationError as exc:
                    err_body = json.dumps({"detail": str(exc)}).encode("utf-8")
                    await send(
                        {
                            "type": "http.response.start",
                            "status": 401,
                            "headers": [
                                (b"content-type", b"application/json"),
                                (
                                    b"content-length",
                                    str(len(err_body)).encode("latin1"),
                                ),
                            ],
                        }
                    )
                    await send(
                        {
                            "type": "http.response.body",
                            "body": err_body,
                            "more_body": False,
                        }
                    )
                    return

                new_req_headers: list[tuple[bytes, bytes]] = []
                for k, v in scope.get("headers", []):
                    lk = k.lower()
                    if lk == b"content-type":
                        new_req_headers.append((b"content-type", b"application/json"))
                    elif lk == b"content-length":
                        new_req_headers.append(
                            (b"content-length", str(len(json_bytes)).encode("latin1"))
                        )
                    else:
                        new_req_headers.append((k, v))

                effective_scope = dict(scope)
                effective_scope["headers"] = new_req_headers

                delivered = False

                async def replay_receive() -> dict[str, Any]:
                    nonlocal delivered
                    if not delivered:
                        delivered = True
                        return {
                            "type": "http.request",
                            "body": json_bytes,
                            "more_body": False,
                        }
                    return await receive()

                effective_receive = replay_receive

        # 3. Check if client requested B-FAST for the response
        if not is_bfast_requested(effective_scope, self.accepted_media_types):
            await self.app(effective_scope, effective_receive, send)
            return

        if not key_resolved and (self.encrypt or self.key is not None):
            active_key, e2ee_headers = resolve_encryption_context(
                effective_scope,
                encrypt=self.encrypt,
                key=self.key,
                session_manager=self.session_manager,
            )

        response_start: dict[str, Any] | None = None
        is_json_response = False
        body_chunks: list[bytes] = []

        async def send_wrapper(message: dict[str, Any]) -> None:
            nonlocal response_start, is_json_response

            msg_type = message.get("type")

            if msg_type == "http.response.start":
                response_start = message
                status = message.get("status", 200)
                if status in (204, 304):
                    if e2ee_headers:
                        patched = dict(message)
                        patched["headers"] = _append_e2ee_raw_headers(
                            list(message.get("headers", [])), e2ee_headers
                        )
                        await send(patched)
                    else:
                        await send(message)
                    return

                headers = message.get("headers", [])
                content_type = ""
                for k, v in headers:
                    if k.lower() == b"content-type":
                        content_type = v.decode("latin1", errors="ignore").lower()
                        break

                if "application/json" in content_type:
                    is_json_response = True
                else:
                    if e2ee_headers:
                        patched = dict(message)
                        patched["headers"] = _append_e2ee_raw_headers(
                            list(headers), e2ee_headers
                        )
                        await send(patched)
                    else:
                        await send(message)

            elif msg_type == "http.response.body":
                if not is_json_response or response_start is None:
                    await send(message)
                    return

                body = message.get("body", b"")
                more_body = message.get("more_body", False)
                if body:
                    body_chunks.append(body)

                if not more_body:
                    full_body = b"".join(body_chunks)
                    converted = False
                    if full_body:
                        try:
                            parsed_data = json.loads(full_body)
                            encoder = self._get_encoder()
                            bfast_bytes = encoder.encode_packed(
                                parsed_data,
                                compress=self.compress,
                                key=active_key,
                            )
                            converted = True
                        except Exception:
                            bfast_bytes = full_body
                    else:
                        bfast_bytes = b""
                        converted = True

                    out_media_type = (
                        self.media_type.encode("latin1")
                        if converted
                        else b"application/json"
                    )
                    content_length_bytes = str(len(bfast_bytes)).encode("latin1")

                    new_headers: list[tuple[bytes, bytes]] = []
                    existing_expose: str | None = None

                    for k, v in response_start.get("headers", []):
                        lower_k = k.lower()
                        if lower_k == b"content-type":
                            new_headers.append((b"content-type", out_media_type))
                        elif lower_k == b"content-length":
                            new_headers.append(
                                (b"content-length", content_length_bytes)
                            )
                        elif lower_k == b"access-control-expose-headers":
                            existing_expose = v.decode("latin1", errors="ignore")
                        else:
                            new_headers.append((k, v))

                    if not any(k.lower() == b"content-length" for k, _ in new_headers):
                        new_headers.append((b"content-length", content_length_bytes))

                    if full_body and converted:
                        new_headers.append(
                            (
                                b"x-bfast-original-length",
                                str(len(full_body)).encode("latin1"),
                            )
                        )

                    for hk, hv in e2ee_headers.items():
                        new_headers.append(
                            (hk.lower().encode("latin1"), hv.encode("latin1"))
                        )

                    merged_expose = merge_expose_headers(
                        existing_expose, EXPOSED_BFAST_HEADERS
                    )
                    new_headers.append(
                        (
                            b"access-control-expose-headers",
                            merged_expose.encode("latin1"),
                        )
                    )

                    new_response_start = dict(response_start)
                    new_response_start["headers"] = new_headers

                    await send(new_response_start)
                    await send(
                        {
                            "type": "http.response.body",
                            "body": bfast_bytes,
                            "more_body": False,
                        }
                    )
            else:
                await send(message)

        await self.app(effective_scope, effective_receive, send_wrapper)
