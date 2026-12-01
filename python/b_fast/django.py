"""
Django and Django Ninja integrations for B-FAST.

Provides:
- BFastDjangoMiddleware: Transparent Content Negotiation & Auto-E2EE middleware for Django.
- BFastRenderer: Native Django Ninja BaseRenderer with optional/auto E2EE support.
- BFastHttpResponse: Django HttpResponse serializing data to B-FAST binary format.
- BFastStreamingHttpResponse: Django StreamingHttpResponse streaming framed B-FAST chunks.
"""

import json
from collections.abc import AsyncIterable, Callable, Iterable, Mapping
from typing import Any

from .fastapi import HANDSHAKE_ONLY_HEADER, _json_default, is_bfast_requested
from .session import (
    EXPOSED_BFAST_HEADERS,
    BFastSessionManager,
    extract_header,
    merge_expose_headers,
    resolve_encryption_context,
    resolve_request_decryption_key,
)

try:
    from django.http import HttpResponse, StreamingHttpResponse

    DJANGO_AVAILABLE = True
except Exception:
    DJANGO_AVAILABLE = False

    class HttpResponse:  # type: ignore[no-redef]
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

    class StreamingHttpResponse:  # type: ignore[no-redef]
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass


NINJA_AVAILABLE = False


class BaseRenderer:  # type: ignore[no-redef]
    media_type: str | None = None
    charset: str = "utf-8"

    def render(self, request: Any, data: Any, *, response_status: int = 200) -> Any:
        raise NotImplementedError


try:
    import sys

    if "django.conf" in sys.modules:
        from django.conf import settings

        if getattr(settings, "configured", False):
            from ninja.renderers import BaseRenderer as _NinjaBaseRenderer

            BaseRenderer = _NinjaBaseRenderer  # type: ignore[misc]
            NINJA_AVAILABLE = True
except Exception:
    pass


def _apply_e2ee_headers_to_django_response(
    response: Any,
    e2ee_headers: Mapping[str, str],
) -> None:
    if not e2ee_headers:
        return
    for hk, hv in e2ee_headers.items():
        response[hk] = hv
    existing_expose = (
        response["Access-Control-Expose-Headers"]
        if "Access-Control-Expose-Headers" in response
        else None
    )
    response["Access-Control-Expose-Headers"] = merge_expose_headers(
        existing_expose, EXPOSED_BFAST_HEADERS
    )


class BFastDjangoMiddleware:
    """
    Transparent Content Negotiation & Auto-E2EE middleware for Django and Django Ninja.

    Can be configured either via constructor kwargs or Django `settings.py`:
    - `BFAST_COMPRESS = True`
    - `BFAST_ENCRYPT = "auto"` (or `False`)
    - `BFAST_KEY = None` (optional 32-byte static key or callable `fn(request) -> bytes`)
    """

    def __init__(
        self,
        get_response: Callable[[Any], Any],
        *,
        compress: bool | None = None,
        encrypt: bool | str | None = None,
        key: bytes | Callable[[Any], bytes | None] | None = None,
        session_manager: BFastSessionManager | None = None,
    ) -> None:
        self.get_response = get_response
        self._compress_override = compress
        self._encrypt_override = encrypt
        self._key_override = key
        self.session_manager = session_manager
        self._encoder: Any | None = None

    def _get_settings(self) -> tuple[bool, bool | str, Any]:
        compress = True
        encrypt: bool | str = False
        key: Any = None
        try:
            from django.conf import settings

            if getattr(settings, "configured", False):
                compress = getattr(settings, "BFAST_COMPRESS", True)
                encrypt = getattr(settings, "BFAST_ENCRYPT", False)
                key = getattr(settings, "BFAST_KEY", None)
        except Exception:
            pass

        if self._compress_override is not None:
            compress = self._compress_override
        if self._encrypt_override is not None:
            encrypt = self._encrypt_override
        if self._key_override is not None:
            key = self._key_override
        return compress, encrypt, key

    def _get_encoder(self) -> Any:
        if self._encoder is None:
            from ._b_fast import BFast

            self._encoder = BFast()
        return self._encoder

    def __call__(self, request: Any) -> Any:
        compress, encrypt, key = self._get_settings()

        if encrypt and extract_header(request, HANDSHAKE_ONLY_HEADER) == "1":
            _, e2ee_headers = resolve_encryption_context(
                request,
                encrypt=encrypt,
                key=key,
                session_manager=self.session_manager,
            )
            resp = HttpResponse(b"", status=204)
            _apply_e2ee_headers_to_django_response(resp, e2ee_headers)
            return resp

        active_key: bytes | None = None
        e2ee_headers: dict[str, str] = {}
        key_resolved = False

        # Decode incoming B-FAST request body if present
        ct = (extract_header(request, "content-type") or "").lower()
        if "application/x-bfast" in ct or "application/vnd.bfast" in ct:
            raw_body = getattr(request, "body", b"")
            if raw_body:
                from ._b_fast import AuthenticationError

                dec_key, dec_headers = resolve_request_decryption_key(
                    request,
                    encrypt=encrypt,
                    key=key,
                    session_manager=self.session_manager,
                )
                if dec_key is not None:
                    active_key = dec_key
                    e2ee_headers.update(dec_headers)
                    key_resolved = True
                try:
                    encoder = self._get_encoder()
                    is_enc = (
                        len(raw_body) >= 4
                        and raw_body[:2] == b"BF"
                        and (raw_body[2] & 0x80) != 0
                    )
                    decoded = encoder.decode_packed(
                        raw_body,
                        decompress=True,
                        key=dec_key if is_enc else None,
                    )
                    json_bytes = json.dumps(decoded, default=_json_default).encode(
                        "utf-8"
                    )
                    request._body = json_bytes
                    if hasattr(request, "META") and isinstance(request.META, dict):
                        request.META["CONTENT_TYPE"] = "application/json"
                        request.META["CONTENT_LENGTH"] = str(len(json_bytes))
                except AuthenticationError as exc:
                    err_json = json.dumps({"detail": str(exc)}).encode("utf-8")
                    return HttpResponse(
                        err_json, content_type="application/json", status=401
                    )

        response = self.get_response(request)

        # Attach headers generated by BFastRenderer (Django Ninja) if any
        renderer_headers = getattr(request, "_bfast_e2ee_headers", None)
        if renderer_headers:
            _apply_e2ee_headers_to_django_response(response, renderer_headers)
            return response

        if not is_bfast_requested(request):
            return response

        resp_ct = (
            response.get("Content-Type", "")
            if hasattr(response, "get")
            else getattr(response, "headers", {}).get("Content-Type", "")
        )
        if "application/json" not in str(resp_ct).lower():
            if e2ee_headers:
                _apply_e2ee_headers_to_django_response(response, e2ee_headers)
            return response

        if not key_resolved and (encrypt or key is not None):
            active_key, e2ee_headers = resolve_encryption_context(
                request,
                encrypt=encrypt,
                key=key,
                session_manager=self.session_manager,
            )

        raw_content = getattr(response, "content", b"")
        if raw_content:
            try:
                parsed = json.loads(raw_content)
                bfast_bytes = self._get_encoder().encode_packed(
                    parsed, compress=compress, key=active_key
                )
                response.content = bfast_bytes
                response["Content-Type"] = "application/x-bfast"
                response["Content-Length"] = str(len(bfast_bytes))
                response["x-bfast-original-length"] = str(len(raw_content))
            except Exception:
                pass

        _apply_e2ee_headers_to_django_response(response, e2ee_headers)
        return response


class BFastRenderer(BaseRenderer):
    """
    Django Ninja renderer that serializes API responses using B-FAST.

    Supports both explicit `key` and `encrypt="auto"` (when paired with `BFastDjangoMiddleware`).
    """

    media_type = "application/x-bfast"
    charset = "utf-8"

    def __init__(
        self,
        compress: bool = True,
        *,
        encrypt: bool | str = False,
        key: bytes | Callable[[Any], bytes | None] | None = None,
        session_manager: BFastSessionManager | None = None,
    ) -> None:
        global NINJA_AVAILABLE
        if not NINJA_AVAILABLE:
            try:
                from ninja.renderers import BaseRenderer  # noqa: F401

                NINJA_AVAILABLE = True
            except Exception:
                raise ImportError(
                    "django-ninja is required to use BFastRenderer. "
                    "Install it with 'pip install bfast-py[django]' or 'pip install django-ninja'."
                ) from None
        self.compress = compress
        self.encrypt = encrypt
        self.key = key
        self.session_manager = session_manager
        self._encoder: Any | None = None

    def render(self, request: Any, data: Any, *, response_status: int = 200) -> bytes:
        if data is None:
            return b""
        if self._encoder is None:
            from ._b_fast import BFast

            self._encoder = BFast()

        active_key, e2ee_headers = resolve_encryption_context(
            request,
            encrypt=self.encrypt,
            key=self.key,
            session_manager=self.session_manager,
        )
        if e2ee_headers and request is not None:
            try:
                request._bfast_e2ee_headers = e2ee_headers
            except Exception:
                pass
        return self._encoder.encode_packed(data, compress=self.compress, key=active_key)


class BFastHttpResponse(HttpResponse):
    """Django HttpResponse that serializes data into B-FAST binary format."""

    def __init__(
        self,
        data: Any = None,
        compress: bool = True,
        content_type: str = "application/x-bfast",
        status: int = 200,
        *,
        key: bytes | Callable[[Any], bytes | None] | None = None,
        encrypt: bool | str = False,
        request: Any = None,
        session_manager: BFastSessionManager | None = None,
        **kwargs: Any,
    ) -> None:
        global DJANGO_AVAILABLE
        if not DJANGO_AVAILABLE:
            try:
                from django.http import HttpResponse  # noqa: F401

                DJANGO_AVAILABLE = True
            except Exception:
                raise ImportError(
                    "Django is required to use BFastHttpResponse. "
                    "Install it with 'pip install bfast-py[django]' or 'pip install django'."
                ) from None

        from ._b_fast import BFast

        active_key, e2ee_headers = resolve_encryption_context(
            request,
            encrypt=encrypt,
            key=key,
            session_manager=session_manager,
        )

        encoder = BFast()
        content = (
            encoder.encode_packed(data, compress=compress, key=active_key)
            if data is not None
            else b""
        )

        super().__init__(
            content=content,
            content_type=content_type,
            status=status,
            **kwargs,
        )
        _apply_e2ee_headers_to_django_response(self, e2ee_headers)


class BFastStreamingHttpResponse(StreamingHttpResponse):
    """Django StreamingHttpResponse that streams framed B-FAST binary chunks."""

    def __init__(
        self,
        streaming_content: Iterable[Any] | AsyncIterable[Any],
        compress: bool = True,
        include_handshake: bool = True,
        include_eos: bool = True,
        content_type: str = "application/x-bfast-stream",
        status: int = 200,
        *,
        key: bytes | Callable[[Any], bytes | None] | None = None,
        encrypt: bool | str = False,
        request: Any = None,
        session_manager: BFastSessionManager | None = None,
        **kwargs: Any,
    ) -> None:
        global DJANGO_AVAILABLE
        if not DJANGO_AVAILABLE:
            try:
                from django.http import StreamingHttpResponse  # noqa: F401

                DJANGO_AVAILABLE = True
            except Exception:
                raise ImportError(
                    "Django is required to use BFastStreamingHttpResponse. "
                    "Install it with 'pip install bfast-py[django]' or 'pip install django'."
                ) from None

        from .streaming import BFastStreamEncoder, is_async_iterable

        active_key, e2ee_headers = resolve_encryption_context(
            request,
            encrypt=encrypt,
            key=key,
            session_manager=session_manager,
        )

        encoder = BFastStreamEncoder(key=active_key)

        if is_async_iterable(streaming_content):
            stream_body = encoder.encode_async_stream(
                streaming_content,
                compress=compress,
                include_handshake=include_handshake,
                include_eos=include_eos,
            )
        elif isinstance(streaming_content, Iterable):
            stream_body = encoder.encode_stream(
                streaming_content,
                compress=compress,
                include_handshake=include_handshake,
                include_eos=include_eos,
            )
        else:
            raise ValueError(
                "streaming_content must be an Iterable or AsyncIterable of serializable items."
            )

        super().__init__(
            streaming_content=stream_body,
            content_type=content_type,
            status=status,
            **kwargs,
        )
        _apply_e2ee_headers_to_django_response(self, e2ee_headers)
