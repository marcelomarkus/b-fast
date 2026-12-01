use pyo3::exceptions::PyValueError;
use pyo3::prelude::*;
use thiserror::Error;

pyo3::create_exception!(b_fast, AuthenticationError, PyValueError);

#[derive(Error, Debug)]
pub enum BFastError {
    #[error("Invalid magic number: expected 'BF'")]
    InvalidMagic,
    #[error("Unsupported protocol version: {0}")]
    UnsupportedVersion(u8),
    #[error("LZ4 decompression failed")]
    DecompressionFailed,
    #[error("Unexpected end of stream at offset {0}")]
    UnexpectedEOF(usize),
    #[error("String too long for header: {0} (max 255 bytes)")]
    StringTooLong(String),
    #[error("Invalid stream magic: expected 'BS'")]
    InvalidStreamMagic,
    #[error("Unsupported stream version: {0}")]
    UnsupportedStreamVersion(u8),
    #[error("Frame size {0} exceeds maximum allowed {1}")]
    FrameSizeExceeded(usize, usize),
    #[error("Unknown frame type: 0x{0:02x}")]
    UnknownFrameType(u8),
    #[error("Cryptographic authentication failed")]
    AuthenticationFailed,
}

impl From<BFastError> for PyErr {
    fn from(err: BFastError) -> PyErr {
        match err {
            BFastError::AuthenticationFailed => AuthenticationError::new_err(err.to_string()),
            _ => PyValueError::new_err(err.to_string()),
        }
    }
}
