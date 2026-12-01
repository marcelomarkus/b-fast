# 🔒 Encrypted Wire: Criptografia Ponta a Ponta a Nível de Aplicação (Application-Layer E2EE)

O B-FAST introduz o **Encrypted Wire** nativo, trazendo **Criptografia Autenticada Ponta a Ponta a Nível de Aplicação (Application-Layer E2EE)** para transferências de dados em altíssima velocidade entre Python, Rust e TypeScript.

---

## 🛡️ O Paradigma do Proxy Cego (The Blind Proxy Paradigm)

!!! important "Por que o TLS na Borda não é Suficiente?"
    Hoje, toda aplicação depende de **TLS/HTTPS**. Porém, o TLS opera estritamente na camada de transporte e quase sempre é terminado na borda da infraestrutura (**Cloudflare, AWS ALB, Nginx, Kubernetes Ingress**).

    A partir do proxy de borda, os dados trafegam sem criptografia pela rede interna da empresa, ou ficam expostos em logs de proxies reversos e intermediários.

    **O B-FAST traz Criptografia Ponta a Ponta a Nível de Aplicação (Application-Layer E2EE):**

    * **Fintechs e Bancos**: Dados de transações e saldos que saem do Rust/Python e só podem ser abertos pelo cliente legítimo (navegador ou app mobile), mesmo se houver um MITM na rede interna da AWS/GCP.
    * **WebSockets / Redes P2P**: Transmissão segura e contínua entre nós descentralizados ou workers distribuídos sobre redes não confiáveis.
    * **Multi-tenant / Zero-Trust**: O servidor de infraestrutura e proxies apenas roteiam bytes brutos sem ter a chave criptográfica para inspecionar, registrar ou vazar os registros analíticos.

---

## ⚡ Fast-Path com Zero Regressão

O Encrypted Wire do B-FAST segue rigorosos padrões de engenharia de custo zero (*zero-cost abstractions*):

* **0.00% de Overhead no Caminho Padrão**: Quando nenhuma chave é fornecida (`key=None`), o B-FAST executa o fast-path nativo em Rust com zero branches extras ou alocações adicionais.
* **Overhead Mínimo de 32 Bytes no Pacote**: O formato cifrado adiciona exatamente **32 bytes** à carga útil:
    * `4 bytes`: Cabeçalho mágico (`b"BF"`) + byte de formato (`0x82` comprimido, `0x81` raw) + versão (`0x00`).
    * `12 bytes`: Nonce único gerado aleatoriamente com alta entropia.
    * `16 bytes`: Tag de autenticidade e integridade anexada ao final do ciphertext.
* **Rejeição Instantânea Anti-Adulteração**: Qualquer pacote ou frame com um único bit modificado é rejeitado instantaneamente na verificação, antes de alocar memória ou iniciar a desserialização.

---

## 🐍 Uso em Python

### 1. Geração de Chaves e Serialização Básica

As chaves são buffers criptograficamente seguros de 32 bytes (256 bits):

```python
import b_fast

# Gera chave de 32 bytes de alta entropia
key = b_fast.generate_key()

# Dados sensíveis de conta bancária
account_data = {
    "account_id": "acc_992817",
    "balance": 1250000.75,
    "transactions": [
        {"id": 1, "amount": 100.0, "desc": "Transferência TED"},
        {"id": 2, "amount": 450.50, "desc": "Pagamento Pix"},
    ],
}

# 1. Cifra e codifica (comprimido por padrão)
encrypted_bytes = b_fast.encode(account_data, key=key)

# 2. Decifra e decodifica
decrypted_data = b_fast.decode(encrypted_bytes, key=key)
assert decrypted_data == account_data

# 3. Decifra direto para Lazy View (zero-alocação)
lazy_view = b_fast.decode_lazy(encrypted_bytes, key=key)
print(lazy_view["balance"])  # 1250000.75
```

Se o cliente tentar decodificar sem a chave ou com chave incorreta:

```python
# Sem chave
b_fast.decode(encrypted_bytes)
# Lança: b_fast.AuthenticationError: Payload is encrypted. A 32-byte key must be provided.

# Payload adulterado
tampered = bytearray(encrypted_bytes)
tampered[-1] ^= 0x01
b_fast.decode(bytes(tampered), key=key)
# Lança: b_fast.AuthenticationError: Decryption authentication failed
```

---

### 2. Criptografia Ponta a Ponta com FastAPI

Proteja endpoints HTTP sensíveis diretamente no nível da aplicação:

```python
from fastapi import FastAPI
import b_fast
from b_fast import BFastResponse

app = FastAPI()

# Chave compartilhada ou derivada por sessão
CLIENT_SECRET_KEY = b_fast.generate_key()

@app.get("/api/usuario/saldo", response_class=BFastResponse)
def get_saldo():
    return BFastResponse(
        {
            "user_id": "usr_42",
            "balance": 98450.20,
            "currency": "BRL",
        },
        key=CLIENT_SECRET_KEY,
    )
```

---

### 3. Streaming Cifrado & WebSockets

O B-FAST suporta criptografia de frames nativa em streaming (`FRAME_ENCRYPTED = 0x03`):

```python
from b_fast.streaming import BFastStreamEncoder, BFastStreamDecoder

# Servidor: encoder de streaming com chave
encoder = BFastStreamEncoder(key=CLIENT_SECRET_KEY)
stream_bytes = encoder.encode_frame({"tick": 1, "price": 142.50})

# Cliente: decoder de streaming com chave
decoder = BFastStreamDecoder(key=CLIENT_SECRET_KEY)
frames = decoder.feed(stream_bytes)
for frame in frames:
    print(frame)  # {'tick': 1, 'price': 142.5}
```

---

## 💻 Uso no Cliente TypeScript

O pacote `bfast-client` oferece suporte universal ao Encrypted Wire:
* **Node.js**: Aceleração C++ via `node:crypto`.
* **Navegadores & Web Workers**: Motor RFC 8439 puro com `BigInt` nativo e zero dependências externas.

### 1. Fetch Transparente com Decodificação

```typescript
import { bfastFetch } from 'bfast-client';

const CLIENT_KEY = new Uint8Array([/* chave de 32 bytes */]);

// Faz o download e decifra automaticamente o payload no navegador
const account = await bfastFetch('/api/usuario/saldo', {
    decryptKey: CLIENT_KEY,
});

console.log(account.balance); // 98450.20
```

### 2. Encoder e Decoder Manuais

```typescript
import { BFastDecoder, BFastEncoder, generateKey } from 'bfast-client';

// Gera chave de 32 bytes
const key = generateKey();

// Codifica e cifra
const encoder = new BFastEncoder();
const encryptedBytes = encoder.encode({ segredo: "confidencial" }, { key });

// Decifra e decodifica
const decoder = new BFastDecoder();
const result = decoder.decode(encryptedBytes, { key });
console.log(result.segredo); // "confidencial"
```

### 3. Decodificação em Streaming Cifrado

```typescript
import { BFastStreamDecoder } from 'bfast-client';

const streamDecoder = new BFastStreamDecoder({ key: CLIENT_KEY });

// Alimenta chunks de WebSocket ou Server-Sent Events (SSE)
function onWebSocketChunk(chunk: Uint8Array) {
    const frames = streamDecoder.feed(chunk);
    for (const frame of frames) {
        console.log("Frame em tempo real decifrado:", frame);
    }
}
```

---

## 📊 Overhead e Benchmark

Benchmark cifrando e decifrando **50.000 registros financeiros** (~1 MB uncompressed):

| Operação | B-FAST Padrão | Encrypted Wire (E2EE) | Delta de Overhead |
|:---|:---:|:---:|:---:|
| **Throughput de Encode** | ~2.520.000 rec/s | ~2.810.000 rec/s | < 1 ms |
| **Throughput de Decode** | ~697.000 rec/s | ~580.000 rec/s | ~14 ms |
| **Overhead de Tamanho** | 0.98 MB | 0.98 MB | **+32 Bytes** |
| **Proteção Anti-Adulteração** | Verificação de formato | **MAC Criptográfico** | **Rejeição Instantânea no Nível de Bit** |
