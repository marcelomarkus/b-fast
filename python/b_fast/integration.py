from collections.abc import AsyncIterable, Callable, Iterable, Mapping
from typing import Any

from .session import (
    EXPOSED_BFAST_HEADERS,
    BFastSessionManager,
    merge_expose_headers,
    resolve_encryption_context,
)

try:
    from fastapi.responses import Response, StreamingResponse

    FASTAPI_AVAILABLE = True
except ImportError:
    try:
        from starlette.responses import Response, StreamingResponse

        FASTAPI_AVAILABLE = True
    except ImportError:

        class Response:  # type: ignore[no-redef]
            def __init__(self, *args: Any, **kwargs: Any) -> None:
                pass

        class StreamingResponse:  # type: ignore[no-redef]
            def __init__(self, *args: Any, **kwargs: Any) -> None:
                pass

        FASTAPI_AVAILABLE = False


def _append_e2ee_raw_headers(
    raw_headers: list[tuple[bytes, bytes]],
    e2ee_headers: Mapping[str, str],
) -> list[tuple[bytes, bytes]]:
    if not e2ee_headers:
        return raw_headers

    updated: list[tuple[bytes, bytes]] = []
    existing_expose: str | None = None
    skip_keys = {k.lower().encode("latin1") for k in e2ee_headers}

    for k, v in raw_headers:
        lower_k = k.lower()
        if lower_k == b"access-control-expose-headers":
            existing_expose = v.decode("latin1", errors="ignore")
        elif lower_k in skip_keys:
            continue
        else:
            updated.append((k, v))

    for hk, hv in e2ee_headers.items():
        updated.append((hk.lower().encode("latin1"), hv.encode("latin1")))

    merged_expose = merge_expose_headers(existing_expose, EXPOSED_BFAST_HEADERS)
    updated.append((b"access-control-expose-headers", merged_expose.encode("latin1")))
    return updated


class BFastResponse(Response):
    """FastAPI/Starlette response class that serializes payloads using B-FAST."""

    media_type = "application/x-bfast"

    def __init__(
        self,
        content: Any = None,
        key: bytes | Callable[[Any], bytes | None] | None = None,
        *,
        compress: bool = True,
        encrypt: bool | str = False,
        request: Any = None,
        session_manager: BFastSessionManager | None = None,
        **kwargs: Any,
    ) -> None:
        if not FASTAPI_AVAILABLE:
            raise ImportError(
                "FastAPI/Starlette is required to use BFastResponse. "
                "Install it with 'pip install bfast-py[fastapi]'."
            )

        from ._b_fast import BFast

        self.encoder = BFast()
        self.compress = compress
        self.encrypt = encrypt
        self._key_spec = key
        self._session_manager = session_manager
        self._raw_payload = content
        self._deferred_scope_negotiation = False
        self.key: bytes | None = None

        e2ee_headers: dict[str, str] = {}
        if (
            request is not None
            or (key is not None and not callable(key))
            or not encrypt
        ):
            if callable(key) and request is None:
                self._deferred_scope_negotiation = True
            else:
                self.key, e2ee_headers = resolve_encryption_context(
                    request,
                    encrypt=encrypt,
                    key=key,
                    session_manager=session_manager,
                )
        else:
            self._deferred_scope_negotiation = True

        init_content = None if self._deferred_scope_negotiation else content
        super().__init__(content=init_content, **kwargs)

        if e2ee_headers and hasattr(self, "raw_headers"):
            self.raw_headers = _append_e2ee_raw_headers(
                list(self.raw_headers), e2ee_headers
            )

    def render(self, content: Any) -> bytes:
        if content is None:
            return b""
        return self.encoder.encode_packed(content, compress=self.compress, key=self.key)

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if self._deferred_scope_negotiation:
            resolved_key, e2ee_headers = resolve_encryption_context(
                scope,
                encrypt=self.encrypt,
                key=self._key_spec,
                session_manager=self._session_manager,
            )
            self.key = resolved_key
            body = (
                self.encoder.encode_packed(
                    self._raw_payload, compress=self.compress, key=resolved_key
                )
                if self._raw_payload is not None
                else b""
            )
            self.body = body

            raw_headers = [
                (k, v)
                for k, v in getattr(self, "raw_headers", [])
                if k.lower() != b"content-length"
            ]
            raw_headers.append((b"content-length", str(len(body)).encode("latin1")))
            raw_headers = _append_e2ee_raw_headers(raw_headers, e2ee_headers)
            self.raw_headers = raw_headers
            self._deferred_scope_negotiation = False

        await super().__call__(scope, receive, send)


class BFastStreamingResponse(StreamingResponse):
    """FastAPI/Starlette streaming response class that streams framed B-FAST chunks.

    Supports both sync and async iterables/generators of Python objects,
    Pydantic models, dicts, or NumPy arrays. Features adaptive buffer coalescing,
    cross-platform zero-copy socket acceleration, and optional/automatic E2EE.
    """

    media_type = "application/x-bfast-stream"

    def __init__(
        self,
        content: Iterable[Any] | AsyncIterable[Any],
        compress: bool = True,
        include_handshake: bool = True,
        include_eos: bool = True,
        status_code: int = 200,
        headers: Mapping[str, str] | None = None,
        background: Any = None,
        native: bool = False,
        chunk_size: int = 65536,
        key: bytes | Callable[[Any], bytes | None] | None = None,
        *,
        encrypt: bool | str = False,
        request: Any = None,
        session_manager: BFastSessionManager | None = None,
        **kwargs: Any,
    ) -> None:
        if not FASTAPI_AVAILABLE:
            raise ImportError(
                "FastAPI/Starlette is required to use BFastStreamingResponse. "
                "Install it with 'pip install bfast-py[fastapi]'."
            )

        from .streaming import is_async_iterable

        if not is_async_iterable(content) and not isinstance(content, Iterable):
            raise ValueError(
                "Content must be an Iterable or AsyncIterable of serializable items."
            )

        self._key_spec = key
        self.encrypt = encrypt
        self._session_manager = session_manager
        self.compress = compress
        self.include_handshake = include_handshake
        self.include_eos = include_eos
        self.native = native
        self.chunk_size = chunk_size
        self._raw_content = content
        self._deferred_scope_negotiation = False
        self.key: bytes | None = None

        e2ee_headers: dict[str, str] = {}
        if (
            request is not None
            or (key is not None and not callable(key))
            or not encrypt
        ):
            if callable(key) and request is None:
                self._deferred_scope_negotiation = True
            else:
                self.key, e2ee_headers = resolve_encryption_context(
                    request,
                    encrypt=encrypt,
                    key=key,
                    session_manager=session_manager,
                )
        else:
            self._deferred_scope_negotiation = True

        stream_body = self._build_stream_iterator(self.key)

        super().__init__(
            content=stream_body,
            status_code=status_code,
            headers=dict(headers) if headers is not None else None,
            media_type=self.media_type,
            background=background,
            **kwargs,
        )

        if e2ee_headers and hasattr(self, "raw_headers"):
            self.raw_headers = _append_e2ee_raw_headers(
                list(self.raw_headers), e2ee_headers
            )

    def _build_stream_iterator(self, active_key: bytes | None) -> Any:
        from .streaming import BFastStreamEncoder, is_async_iterable

        self.encoder = BFastStreamEncoder(key=active_key)
        if is_async_iterable(self._raw_content):
            return self.encoder.encode_async_stream(
                self._raw_content,
                compress=self.compress,
                include_handshake=self.include_handshake,
                include_eos=self.include_eos,
                chunk_size=self.chunk_size,
            )
        return self.encoder.encode_stream(
            self._raw_content,  # type: ignore[arg-type]
            compress=self.compress,
            include_handshake=self.include_handshake,
            include_eos=self.include_eos,
            chunk_size=self.chunk_size,
        )

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        """ASGI handler with dynamic E2EE negotiation and direct socket transport optimization."""
        if self._deferred_scope_negotiation:
            from .streaming import is_async_iterable

            resolved_key, e2ee_headers = resolve_encryption_context(
                scope,
                encrypt=self.encrypt,
                key=self._key_spec,
                session_manager=self._session_manager,
            )
            self.key = resolved_key
            built_iter = self._build_stream_iterator(resolved_key)
            if is_async_iterable(built_iter):
                self.body_iterator = built_iter
            else:
                try:
                    from starlette.concurrency import iterate_in_threadpool

                    self.body_iterator = iterate_in_threadpool(built_iter)
                except ImportError:

                    async def _async_wrap(sync_it: Any) -> Any:
                        for item in sync_it:
                            yield item

                    self.body_iterator = _async_wrap(built_iter)

            if e2ee_headers and hasattr(self, "raw_headers"):
                self.raw_headers = _append_e2ee_raw_headers(
                    list(self.raw_headers), e2ee_headers
                )
            self._deferred_scope_negotiation = False

        if self.native and scope.get("type") == "http":
            sock = None
            transport = scope.get("transport")
            if transport is None and hasattr(send, "__self__"):
                transport = getattr(send.__self__, "transport", None)

            if transport is not None and hasattr(transport, "get_extra_info"):
                sock = transport.get_extra_info("socket")

            if sock is not None and hasattr(sock, "fileno"):
                from .streaming import BFastSocketStreamer, is_async_iterable

                raw_headers = getattr(self, "raw_headers", [])
                await send(
                    {
                        "type": "http.response.start",
                        "status": self.status_code,
                        "headers": raw_headers,
                    }
                )

                streamer = BFastSocketStreamer(
                    sock,
                    compress=self.compress,
                    native=True,
                    buffer_size=self.chunk_size,
                    key=self.key,
                )
                try:
                    if is_async_iterable(self._raw_content):
                        await streamer.stream_async(
                            self._raw_content,
                            include_handshake=self.include_handshake,
                            include_eos=self.include_eos,
                        )
                    else:
                        streamer.stream(
                            self._raw_content,  # type: ignore[arg-type]
                            include_handshake=self.include_handshake,
                            include_eos=self.include_eos,
                        )
                finally:
                    streamer.close()

                await send(
                    {"type": "http.response.body", "body": b"", "more_body": False}
                )
                if self.background is not None:
                    await self.background()
                return

        await super().__call__(scope, receive, send)
