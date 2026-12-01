"""
Universal session and encryption key negotiation for B-FAST.

Provides framework-agnostic helpers to support both:
- Explicit encryption keys (`key=bytes` or `key=callable(request)`)
- Automatic zero-config ephemeral E2EE (`encrypt="auto"` / `encrypt=True`)
across FastAPI, Starlette, Django, Django Ninja, Flask, Quart, Litestar, aiohttp,
and custom HTTP/WebSocket transports.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from typing import Any

from ._b_fast import (
    BFastSessionManager,
    derive_shared_key,
    generate_key,
    generate_keypair,
)

KEY_EXCHANGE_HEADER = "x-bfast-key-exchange"
SESSION_HEADER = "x-bfast-session"
ORIGINAL_LENGTH_HEADER = "x-bfast-original-length"

EXPOSED_BFAST_HEADERS: tuple[str, ...] = (
    KEY_EXCHANGE_HEADER,
    SESSION_HEADER,
    ORIGINAL_LENGTH_HEADER,
)

_DEFAULT_SESSION_MANAGER: BFastSessionManager | None = None


def get_default_session_manager() -> BFastSessionManager:
    """Return the shared process-wide BFastSessionManager instance."""
    global _DEFAULT_SESSION_MANAGER
    if _DEFAULT_SESSION_MANAGER is None:
        _DEFAULT_SESSION_MANAGER = BFastSessionManager()
    return _DEFAULT_SESSION_MANAGER


def extract_header(headers_or_request: Any, name: str) -> str | None:
    """
    Extract an HTTP header value case-insensitively from any common Python request/header object.

    Supports:
    - ASGI scope dicts (`{"headers": [(b"...", b"...")]}`)
    - Starlette / FastAPI / Litestar / Quart / aiohttp Request objects (`.headers`)
    - Django HttpRequest (`.headers` or WSGI `.META["HTTP_..."]`)
    - WSGI environ dicts (`{"HTTP_...": "..."}`)
    - Standard dicts / Mappings
    - Sequences of `(key, value)` str or bytes tuples
    """
    if headers_or_request is None:
        return None

    target_lower = name.lower()
    target_bytes = target_lower.encode("latin1")

    # 1. ASGI scope dictionary
    if (
        isinstance(headers_or_request, dict)
        and "headers" in headers_or_request
        and isinstance(headers_or_request["headers"], (list, tuple))
    ):
        for k, v in headers_or_request["headers"]:
            if isinstance(k, bytes):
                if k.lower() == target_bytes:
                    return (
                        v.decode("latin1", errors="ignore")
                        if isinstance(v, bytes)
                        else str(v)
                    )
            elif str(k).lower() == target_lower:
                return (
                    v.decode("latin1", errors="ignore")
                    if isinstance(v, bytes)
                    else str(v)
                )
        return None

    # 2. Request object with .headers attribute (FastAPI, Starlette, Django 2.2+, Flask 2+)
    if hasattr(headers_or_request, "headers"):
        hdrs = headers_or_request.headers
        if hasattr(hdrs, "get"):
            val = hdrs.get(name) or hdrs.get(target_lower)
            if val is not None:
                return str(val)
        if hasattr(hdrs, "items"):
            for k, v in hdrs.items():
                if str(k).lower() == target_lower:
                    return str(v)

    # 3. Django / WSGI .META fallback
    meta = getattr(headers_or_request, "META", None)
    if isinstance(meta, Mapping):
        wsgi_key = "HTTP_" + target_lower.upper().replace("-", "_")
        val = meta.get(wsgi_key)
        if val is not None:
            return str(val)

    # 4. Plain Mapping / WSGI environ dict
    if isinstance(headers_or_request, Mapping):
        if name in headers_or_request:
            v = headers_or_request[name]
            return (
                v.decode("latin1", errors="ignore") if isinstance(v, bytes) else str(v)
            )
        if target_lower in headers_or_request:
            v = headers_or_request[target_lower]
            return (
                v.decode("latin1", errors="ignore") if isinstance(v, bytes) else str(v)
            )
        wsgi_key = "HTTP_" + target_lower.upper().replace("-", "_")
        if wsgi_key in headers_or_request:
            return str(headers_or_request[wsgi_key])
        for k, v in headers_or_request.items():
            k_str = (
                k.decode("latin1", errors="ignore") if isinstance(k, bytes) else str(k)
            )
            if k_str.lower() == target_lower:
                return (
                    v.decode("latin1", errors="ignore")
                    if isinstance(v, bytes)
                    else str(v)
                )
        return None

    # 5. Sequence of (key, value) tuples
    if isinstance(headers_or_request, Sequence) and not isinstance(
        headers_or_request, (str, bytes, bytearray)
    ):
        for item in headers_or_request:
            if isinstance(item, (list, tuple)) and len(item) == 2:
                k, v = item
                k_str = (
                    k.decode("latin1", errors="ignore")
                    if isinstance(k, bytes)
                    else str(k)
                )
                if k_str.lower() == target_lower:
                    return (
                        v.decode("latin1", errors="ignore")
                        if isinstance(v, bytes)
                        else str(v)
                    )

    return None


def resolve_encryption_context(
    headers_or_request: Any = None,
    *,
    encrypt: bool | str = False,
    key: bytes | Callable[[Any], bytes | None] | None = None,
    session_manager: BFastSessionManager | None = None,
) -> tuple[bytes | None, dict[str, str]]:
    """
    Resolve the active encryption key and any outgoing negotiation headers for a response.

    Args:
        headers_or_request: Request, ASGI scope, WSGI environ, or headers mapping/tuples.
        encrypt: Set to `"auto"` or `True` to enable automatic ephemeral E2EE negotiation.
        key: Optional explicit 32-byte key or callable `fn(headers_or_request) -> bytes | None`.
        session_manager: Optional custom `BFastSessionManager` (uses global default if omitted).

    Returns:
        Tuple of `(encryption_key_or_none, response_headers_dict)`.
    """
    if key is not None:
        resolved = key(headers_or_request) if callable(key) else bytes(key)
        return resolved, {}

    if not encrypt:
        return None, {}

    if encrypt not in (True, "auto"):
        raise ValueError(
            f"Invalid encrypt option: {encrypt!r}. Expected False, True, or 'auto'."
        )

    mgr = (
        session_manager
        if session_manager is not None
        else get_default_session_manager()
    )
    client_kx = extract_header(headers_or_request, KEY_EXCHANGE_HEADER)
    sid = extract_header(headers_or_request, SESSION_HEADER)

    negotiated = mgr.negotiate(client_kx, sid)
    if negotiated is None:
        return None, {}

    derived_key, resp_kx, resp_sid = negotiated
    resp_headers: dict[str, str] = {SESSION_HEADER: resp_sid}
    if resp_kx is not None:
        resp_headers[KEY_EXCHANGE_HEADER] = resp_kx
    return derived_key, resp_headers


def resolve_request_decryption_key(
    headers_or_request: Any = None,
    *,
    encrypt: bool | str = False,
    key: bytes | Callable[[Any], bytes | None] | None = None,
    session_manager: BFastSessionManager | None = None,
) -> tuple[bytes | None, dict[str, str]]:
    """
    Resolve the decryption key for an incoming encrypted B-FAST request body.

    Supports explicit `key`, active cached `x-bfast-session`, or 0-RTT negotiation.
    """
    if key is not None:
        resolved = key(headers_or_request) if callable(key) else bytes(key)
        return resolved, {}

    mgr = (
        session_manager
        if session_manager is not None
        else get_default_session_manager()
    )
    sid = extract_header(headers_or_request, SESSION_HEADER)
    if sid:
        cached = mgr.lookup_session(sid)
        if cached is not None:
            return cached, {SESSION_HEADER: sid}

    if encrypt:
        return resolve_encryption_context(
            headers_or_request,
            encrypt=encrypt,
            key=None,
            session_manager=mgr,
        )

    return None, {}


def merge_expose_headers(
    existing_expose: str | None,
    extra_headers: Sequence[str] = EXPOSED_BFAST_HEADERS,
) -> str:
    """Merge B-FAST headers into Access-Control-Expose-Headers without duplicates."""
    seen: set[str] = set()
    ordered: list[str] = []

    if existing_expose:
        for part in existing_expose.split(","):
            cleaned = part.strip()
            if cleaned and cleaned.lower() not in seen:
                seen.add(cleaned.lower())
                ordered.append(cleaned)

    for h in extra_headers:
        cleaned = h.strip()
        if cleaned and cleaned.lower() not in seen:
            seen.add(cleaned.lower())
            ordered.append(cleaned)

    return ", ".join(ordered)


__all__ = [
    "BFastSessionManager",
    "KEY_EXCHANGE_HEADER",
    "SESSION_HEADER",
    "ORIGINAL_LENGTH_HEADER",
    "EXPOSED_BFAST_HEADERS",
    "derive_shared_key",
    "extract_header",
    "generate_key",
    "generate_keypair",
    "get_default_session_manager",
    "merge_expose_headers",
    "resolve_encryption_context",
    "resolve_request_decryption_key",
]
