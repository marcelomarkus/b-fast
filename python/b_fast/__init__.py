"""
B-FAST: Binary Fast Adaptive Serialization Transfer

Ultra-fast binary serialization library with Rust backend.
"""

from ._b_fast import (
    AuthenticationError,
    BFast,
    BFastError,
    BFastLazyView,
    BFastNativeSender,
    BFastSessionManager,
    derive_shared_key,
    generate_key,
    generate_keypair,
    is_native_available,
    send_native_socket,
)
from .data import decode_dataframe, encode_dataframe
from .django import (
    BFastDjangoMiddleware,
    BFastHttpResponse,
    BFastRenderer,
    BFastStreamingHttpResponse,
)
from .fastapi import BFastMiddleware, is_bfast_requested
from .fastmcp import (
    FastMCPBFast,
    bfast_resource,
    bfast_tool,
    decode_mcp_resource,
    encode_mcp_resource,
)
from .integration import BFastResponse, BFastStreamingResponse
from .mcp import (
    is_bfast_stream_requested,
    stream_mcp_async_tool_results,
    stream_mcp_tool_results,
    wrap_mcp_tool_output,
)
from .session import (
    get_default_session_manager,
    resolve_encryption_context,
    resolve_request_decryption_key,
)
from .streaming import BFastSocketStreamer, BFastStreamDecoder, BFastStreamEncoder

try:
    from ._b_fast import __version__
except (ImportError, AttributeError):
    try:
        from importlib.metadata import version as _version

        __version__ = _version("bfast-py")
    except Exception:
        __version__ = "unknown"


def encode(data: object, compress: bool = True, key: bytes | None = None) -> bytes:
    """Encode Python object to B-FAST binary format.

    Args:
        data: Python object to encode
        compress: Enable compression (default: True)
        key: Optional 32-byte encryption key (default: None)
    """
    return BFast().encode_packed(data, compress=compress, key=key)


def decode(data: bytes, decompress: bool = True, key: bytes | None = None) -> object:
    """Decode B-FAST binary data to Python object.

    Args:
        data: B-FAST binary data
        decompress: Enable decompression (default: True)
        key: Optional 32-byte decryption key (default: None)
    """
    return BFast().decode_packed(data, decompress=decompress, key=key)


def decode_lazy(
    data: bytes, decompress: bool = True, key: bytes | None = None
) -> BFastLazyView:
    """Decode B-FAST binary payload into a zero-allocation lazy view.

    Values and nested structures are parsed on-demand as attributes or keys are accessed.

    Args:
        data: B-FAST binary data
        decompress: Enable decompression (default: True)
        key: Optional 32-byte decryption key (default: None)
    """
    return BFast().decode_lazy(data, decompress=decompress, key=key)


__all__ = [
    "__version__",
    "AuthenticationError",
    "BFast",
    "BFastError",
    "BFastLazyView",
    "BFastSessionManager",
    "generate_key",
    "generate_keypair",
    "derive_shared_key",
    "get_default_session_manager",
    "resolve_encryption_context",
    "resolve_request_decryption_key",
    "encode",
    "decode",
    "decode_lazy",
    "BFastResponse",
    "BFastStreamingResponse",
    "BFastMiddleware",
    "is_bfast_requested",
    "BFastDjangoMiddleware",
    "BFastRenderer",
    "BFastHttpResponse",
    "BFastStreamingHttpResponse",
    "encode_dataframe",
    "decode_dataframe",
    "BFastStreamEncoder",
    "BFastStreamDecoder",
    "BFastSocketStreamer",
    "BFastNativeSender",
    "is_native_available",
    "send_native_socket",
    "wrap_mcp_tool_output",
    "stream_mcp_tool_results",
    "stream_mcp_async_tool_results",
    "is_bfast_stream_requested",
    "bfast_tool",
    "bfast_resource",
    "encode_mcp_resource",
    "decode_mcp_resource",
    "FastMCPBFast",
]
