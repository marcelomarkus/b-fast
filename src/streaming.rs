use crate::PyObject;
use pyo3::exceptions::PyValueError;
use pyo3::prelude::*;

use crate::BFast;

pub const STREAM_MAGIC: [u8; 2] = [0x42, 0x53]; // 'BS'
pub const STREAM_VERSION: u8 = 0x01;

pub const FRAME_EOS: u8 = 0x00;
pub const FRAME_DATA: u8 = 0x01;
pub const FRAME_DICT_DELTA: u8 = 0x02;
pub const FRAME_ENCRYPTED: u8 = 0x03;

pub const DEFAULT_MAX_FRAME_SIZE: usize = 64 * 1024 * 1024; // 64 MB

#[pyclass]
pub struct BFastStreamDecoder {
    buffer: Vec<u8>,
    read_pos: usize,
    handshake_received: bool,
    expect_handshake: Option<bool>,
    max_frame_size: usize,
    is_eos: bool,
    b_fast: BFast,
    key: Option<Vec<u8>>,
}

#[pymethods]
impl BFastStreamDecoder {
    #[new]
    #[pyo3(signature = (*, max_frame_size = DEFAULT_MAX_FRAME_SIZE, expect_handshake = None, key = None))]
    pub fn new(
        max_frame_size: usize,
        expect_handshake: Option<bool>,
        key: Option<Vec<u8>>,
    ) -> Self {
        let handshake_received = matches!(expect_handshake, Some(false));
        BFastStreamDecoder {
            buffer: Vec::with_capacity(8192),
            read_pos: 0,
            handshake_received,
            expect_handshake,
            max_frame_size,
            is_eos: false,
            b_fast: BFast::new(),
            key,
        }
    }

    pub fn feed(&mut self, py: Python, chunk: &[u8]) -> PyResult<Vec<PyObject>> {
        if chunk.is_empty() {
            return Ok(Vec::new());
        }

        // Amortized compaction of the read buffer
        if self.read_pos > 0 {
            if self.read_pos == self.buffer.len() {
                self.buffer.clear();
                self.read_pos = 0;
            } else if self.read_pos >= 32768 && self.read_pos >= self.buffer.len() / 2 {
                self.buffer.drain(0..self.read_pos);
                self.read_pos = 0;
            }
        }

        self.buffer.extend_from_slice(chunk);
        let mut results = Vec::new();

        // 1. Process Stream Handshake (if not yet processed)
        if !self.handshake_received {
            let available = self.buffer.len() - self.read_pos;
            if available >= 2 {
                if self.buffer[self.read_pos..self.read_pos + 2] == STREAM_MAGIC {
                    if available < 4 {
                        // Handshake detected but incomplete; await remainder of 4-byte header
                        return Ok(results);
                    }
                    let version = self.buffer[self.read_pos + 2];
                    if version != STREAM_VERSION {
                        return Err(PyValueError::new_err(format!(
                            "Unsupported stream version: {} (expected {})",
                            version, STREAM_VERSION
                        )));
                    }
                    // Flags byte at self.read_pos + 3 is reserved
                    self.read_pos += 4;
                    self.handshake_received = true;
                } else if self.expect_handshake == Some(true) {
                    return Err(PyValueError::new_err(
                        "Expected stream handshake 'BS' not found",
                    ));
                } else {
                    // Not starting with 'BS' and handshake not strictly required: assume raw frames
                    self.handshake_received = true;
                }
            }
        }

        // 2. Process Length-Prefixed Frames
        while !self.is_eos {
            let available = self.buffer.len() - self.read_pos;
            if available < 6 {
                // Incomplete frame header (needs 4B length + 1B type + 1B flags)
                break;
            }

            let payload_len = u32::from_le_bytes(
                self.buffer[self.read_pos..self.read_pos + 4]
                    .try_into()
                    .unwrap(),
            ) as usize;
            let frame_type = self.buffer[self.read_pos + 4];
            let flags = self.buffer[self.read_pos + 5];

            // Security check against out-of-memory DoS attacks
            if payload_len > self.max_frame_size {
                let err_msg = format!(
                    "Frame size {} exceeds maximum allowed {}",
                    payload_len, self.max_frame_size
                );
                self.clear();
                return Err(PyValueError::new_err(err_msg));
            }

            // End-of-Stream frame
            if frame_type == FRAME_EOS {
                self.read_pos += 6 + payload_len;
                self.is_eos = true;
                break;
            }

            if available < 6 + payload_len {
                // Incomplete frame payload, wait for next network chunk
                break;
            }

            let frame_start = self.read_pos + 6;
            let frame_end = frame_start + payload_len;
            let frame_bytes = &self.buffer[frame_start..frame_end];

            if frame_type == FRAME_DATA {
                let is_compressed = (flags & 0x01) != 0;
                let decoded_obj =
                    self.b_fast
                        .decode_packed(py, frame_bytes, is_compressed, None)?;
                results.push(decoded_obj);
            } else if frame_type == FRAME_ENCRYPTED {
                let k = self.key.as_deref().ok_or_else(|| {
                    crate::errors::AuthenticationError::new_err(
                        "Received encrypted streaming frame, but no decryption key was configured on BFastStreamDecoder",
                    )
                })?;
                let decrypted_frame =
                    crate::crypto::decrypt_frame_payload(frame_bytes, k, flags)
                        .map_err(|e| crate::errors::AuthenticationError::new_err(e.to_string()))?;
                let is_compressed = (flags & 0x01) != 0;
                let decoded_obj =
                    self.b_fast
                        .decode_packed(py, &decrypted_frame, is_compressed, None)?;
                results.push(decoded_obj);
            } else if frame_type == FRAME_DICT_DELTA {
                // Reserved for future progressive dictionary delta frames
            } else {
                let err_msg = format!("Unknown frame type: 0x{:02x}", frame_type);
                self.clear();
                return Err(PyValueError::new_err(err_msg));
            }

            self.read_pos = frame_end;
        }

        Ok(results)
    }

    #[getter]
    pub fn is_eos(&self) -> bool {
        self.is_eos
    }

    #[getter]
    pub fn pending_bytes(&self) -> usize {
        self.buffer.len() - self.read_pos
    }

    #[getter]
    pub fn handshake_received(&self) -> bool {
        self.handshake_received
    }

    pub fn clear(&mut self) {
        self.buffer.clear();
        self.read_pos = 0;
        self.handshake_received = matches!(self.expect_handshake, Some(false));
        self.is_eos = false;
    }

    pub fn reset(&mut self) {
        self.clear();
    }
}

#[pyclass]
pub struct BFastStreamEncoder {
    b_fast: BFast,
    key: Option<Vec<u8>>,
}

impl Default for BFastStreamEncoder {
    fn default() -> Self {
        Self::new(None)
    }
}

#[pymethods]
impl BFastStreamEncoder {
    #[new]
    #[pyo3(signature = (*, key = None))]
    pub fn new(key: Option<Vec<u8>>) -> Self {
        BFastStreamEncoder {
            b_fast: BFast::new(),
            key,
        }
    }

    #[pyo3(signature = (obj, *, compress = true, key = None))]
    pub fn encode_frame(
        &mut self,
        obj: &Bound<'_, PyAny>,
        compress: bool,
        key: Option<&[u8]>,
    ) -> PyResult<PyObject> {
        let eff_key = key.or(self.key.as_deref());
        self.b_fast.encode_frame(obj, compress, eff_key)
    }

    #[pyo3(signature = (iterable, *, compress = true, include_handshake = true, include_eos = true, chunk_size = 65536))]
    pub fn encode_stream_chunks(
        &mut self,
        py: Python,
        iterable: &Bound<'_, PyAny>,
        compress: bool,
        include_handshake: bool,
        include_eos: bool,
        chunk_size: usize,
    ) -> PyResult<Vec<PyObject>> {
        let mut chunks = Vec::new();
        let mut buffer = Vec::with_capacity(chunk_size.max(8192) + 4096);

        if include_handshake {
            buffer.extend_from_slice(&STREAM_MAGIC);
            buffer.push(STREAM_VERSION);
            buffer.push(0x00);
        }

        let is_list = unsafe { pyo3::ffi::PyList_CheckExact(iterable.as_ptr()) != 0 };
        if is_list {
            let list_ptr = iterable.as_ptr();
            let list_len = unsafe { pyo3::ffi::PyList_Size(list_ptr) };
            for i in 0..list_len {
                let item_ptr = unsafe { pyo3::ffi::PyList_GetItem(list_ptr, i) };
                let item = unsafe { Bound::from_borrowed_ptr(py, item_ptr) };
                self.b_fast.encode_packed_internal(&item, compress)?;
                let is_comp = if self.b_fast.last_was_compressed {
                    1u8
                } else {
                    0u8
                };
                let payload_slice = if self.b_fast.last_was_compressed {
                    &self.b_fast.compressed_buffer[..]
                } else {
                    &self.b_fast.work_buffer[..]
                };

                if let Some(k) = self.key.as_deref() {
                    let enc = crate::crypto::encrypt_frame_payload(
                        payload_slice,
                        k,
                        self.b_fast.last_was_compressed,
                    )
                    .map_err(|e| crate::errors::AuthenticationError::new_err(e.to_string()))?;
                    let len = enc.len() as u32;
                    let header = [
                        (len & 0xFF) as u8,
                        ((len >> 8) & 0xFF) as u8,
                        ((len >> 16) & 0xFF) as u8,
                        ((len >> 24) & 0xFF) as u8,
                        FRAME_ENCRYPTED,
                        is_comp,
                    ];
                    buffer.extend_from_slice(&header);
                    buffer.extend_from_slice(&enc);
                } else {
                    let len = payload_slice.len() as u32;
                    let header = [
                        (len & 0xFF) as u8,
                        ((len >> 8) & 0xFF) as u8,
                        ((len >> 16) & 0xFF) as u8,
                        ((len >> 24) & 0xFF) as u8,
                        FRAME_DATA,
                        is_comp,
                    ];
                    buffer.extend_from_slice(&header);
                    buffer.extend_from_slice(payload_slice);
                }

                if chunk_size > 0 && buffer.len() >= chunk_size {
                    let py_bytes = pyo3::types::PyBytes::new(py, &buffer);
                    chunks.push(py_bytes.into());
                    buffer.clear();
                }
            }
        } else {
            for item in iterable.try_iter()? {
                let item = item?;
                self.b_fast.encode_packed_internal(&item, compress)?;
                let is_comp = if self.b_fast.last_was_compressed {
                    1u8
                } else {
                    0u8
                };
                let payload_slice = if self.b_fast.last_was_compressed {
                    &self.b_fast.compressed_buffer[..]
                } else {
                    &self.b_fast.work_buffer[..]
                };

                if let Some(k) = self.key.as_deref() {
                    let enc = crate::crypto::encrypt_frame_payload(
                        payload_slice,
                        k,
                        self.b_fast.last_was_compressed,
                    )
                    .map_err(|e| crate::errors::AuthenticationError::new_err(e.to_string()))?;
                    let len = enc.len() as u32;
                    let header = [
                        (len & 0xFF) as u8,
                        ((len >> 8) & 0xFF) as u8,
                        ((len >> 16) & 0xFF) as u8,
                        ((len >> 24) & 0xFF) as u8,
                        FRAME_ENCRYPTED,
                        is_comp,
                    ];
                    buffer.extend_from_slice(&header);
                    buffer.extend_from_slice(&enc);
                } else {
                    let len = payload_slice.len() as u32;
                    let header = [
                        (len & 0xFF) as u8,
                        ((len >> 8) & 0xFF) as u8,
                        ((len >> 16) & 0xFF) as u8,
                        ((len >> 24) & 0xFF) as u8,
                        FRAME_DATA,
                        is_comp,
                    ];
                    buffer.extend_from_slice(&header);
                    buffer.extend_from_slice(payload_slice);
                }

                if chunk_size > 0 && buffer.len() >= chunk_size {
                    let py_bytes = pyo3::types::PyBytes::new(py, &buffer);
                    chunks.push(py_bytes.into());
                    buffer.clear();
                }
            }
        }

        if include_eos {
            buffer.extend_from_slice(&[0x00, 0x00, 0x00, 0x00, FRAME_EOS, 0x00]);
        }

        if !buffer.is_empty() {
            let py_bytes = pyo3::types::PyBytes::new(py, &buffer);
            chunks.push(py_bytes.into());
        }

        Ok(chunks)
    }

    #[staticmethod]
    pub fn get_handshake(py: Python) -> PyResult<PyObject> {
        BFast::get_stream_handshake(py)
    }

    #[staticmethod]
    pub fn get_eos_frame(py: Python) -> PyResult<PyObject> {
        BFast::get_eos_frame(py)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_stream_constants() {
        assert_eq!(STREAM_MAGIC, [0x42, 0x53]);
        assert_eq!(STREAM_VERSION, 0x01);
        assert_eq!(FRAME_EOS, 0x00);
        assert_eq!(FRAME_DATA, 0x01);
        assert_eq!(FRAME_DICT_DELTA, 0x02);
        assert_eq!(DEFAULT_MAX_FRAME_SIZE, 64 * 1024 * 1024);
    }
}
