import pytest

from b_fast import AuthenticationError, decode, decode_lazy, encode, generate_key
from b_fast.streaming import BFastStreamDecoder, BFastStreamEncoder


def test_generate_key():
    key1 = generate_key()
    key2 = generate_key()
    assert isinstance(key1, bytes)
    assert len(key1) == 32
    assert len(key2) == 32
    assert key1 != key2


def test_encrypted_roundtrip_compressed():
    key = generate_key()
    data = {
        "account_id": "acc_992817",
        "balance": 1250000.75,
        "is_active": True,
        "transactions": [
            {"id": 1, "amount": 100.0, "desc": "Wire transfer"},
            {"id": 2, "amount": 450.50, "desc": "Payment"},
        ],
    }

    encrypted = encode(data, compress=True, key=key)
    assert isinstance(encrypted, bytes)
    assert encrypted[:2] == b"BF"
    # Format byte with 0x80 bitmask
    assert encrypted[2] & 0x80 != 0

    decrypted = decode(encrypted, key=key)
    assert decrypted == data


def test_encrypted_roundtrip_uncompressed():
    key = generate_key()
    data = {"simple": "data", "count": 42}

    encrypted = encode(data, compress=False, key=key)
    assert encrypted[2] == 0x81  # FORMAT_ENCRYPTED_UNCOMPRESSED

    decrypted = decode(encrypted, key=key)
    assert decrypted == data


def test_missing_key_raises_authentication_error():
    key = generate_key()
    data = {"secret": "credentials"}
    encrypted = encode(data, key=key)

    with pytest.raises(AuthenticationError, match="Payload is encrypted"):
        decode(encrypted)


def test_wrong_key_raises_authentication_error():
    key1 = generate_key()
    key2 = generate_key()
    data = {"patient_record": "classified medical data"}
    encrypted = encode(data, key=key1)

    with pytest.raises(AuthenticationError, match="authentication failed"):
        decode(encrypted, key=key2)


def test_single_bit_tampering_raises_authentication_error():
    key = generate_key()
    data = {"ledger_audit": "immutable_financial_row"}
    encrypted = bytearray(encode(data, key=key))

    # Flip 1 bit in the ciphertext / tag region
    encrypted[-1] ^= 0x01

    with pytest.raises(AuthenticationError, match="authentication failed"):
        decode(bytes(encrypted), key=key)


def test_header_tampering_raises_authentication_error():
    key = generate_key()
    data = {"token": "confidential_jwt"}
    encrypted = bytearray(encode(data, key=key))

    # Tamper with format byte
    encrypted[2] ^= 0x01

    with pytest.raises(AuthenticationError, match="authentication failed"):
        decode(bytes(encrypted), key=key)


def test_key_provided_for_unencrypted_payload_raises():
    key = generate_key()
    data = {"public": "data"}
    unencrypted = encode(data)

    with pytest.raises(AuthenticationError, match="not an encrypted B-FAST payload"):
        decode(unencrypted, key=key)


def test_invalid_key_length_raises():
    short_key = b"short_16_bytes!!"
    data = {"hello": "world"}

    with pytest.raises(AuthenticationError, match="Invalid key size"):
        encode(data, key=short_key)


def test_encrypted_decode_lazy():
    key = generate_key()
    data = {"user": "Alice", "nested": {"role": "Admin", "level": 10}}
    encrypted = encode(data, key=key)

    lazy_view = decode_lazy(encrypted, key=key)
    assert lazy_view["user"] == "Alice"
    assert lazy_view["nested"]["role"] == "Admin"
    assert lazy_view["nested"]["level"] == 10


def test_streaming_encryption_roundtrip():
    key = generate_key()
    encoder = BFastStreamEncoder(key=key)
    decoder = BFastStreamDecoder(key=key)

    items = [
        {"tick": 1, "price": 100.5},
        {"tick": 2, "price": 101.2},
        {"tick": 3, "price": 99.8},
    ]

    chunks = encoder.encode_stream_chunks(items, compress=True)
    assert len(chunks) > 0

    all_decoded = []
    for chunk in chunks:
        results = decoder.feed(chunk)
        all_decoded.extend(results)

    assert all_decoded == items
    assert decoder.is_eos


def test_streaming_tampered_frame_raises():
    key = generate_key()
    encoder = BFastStreamEncoder(key=key)
    decoder = BFastStreamDecoder(key=key)

    items = [{"tick": 1, "price": 100.5}]
    chunks = encoder.encode_stream_chunks(
        items, include_handshake=False, include_eos=False
    )
    chunk = bytearray(chunks[0])

    # Tamper with the encrypted frame bytes
    chunk[-2] ^= 0x42

    with pytest.raises(AuthenticationError, match="authentication failed"):
        decoder.feed(bytes(chunk))


def test_standard_unencrypted_path_still_identical():
    """Verify standard unencrypted path is 100% functional and unchanged."""
    data = {"standard": "payload", "numbers": list(range(100))}
    raw = encode(data)
    assert raw[:2] != b"BF" or raw[2] & 0x80 == 0
    res = decode(raw)
    assert res == data
