# 🔒 Encrypted Wire: Criptografia Ponta a Ponta a Nível de Aplicação (Application-Layer E2EE)

O B-FAST introduz o **Encrypted Wire** nativo, trazendo **Criptografia Autenticada Ponta a Ponta a Nível de Aplicação (Application-Layer E2EE)** para transferências de dados em altíssima velocidade entre Python e TypeScript.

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

## ⚡ Opcional (Opt-In) e Zero Regressão

O Encrypted Wire é **100% opcional**, preservando a velocidade máxima nas rotas padrão:

* **Impacto Zero por Padrão**: Quando nenhuma chave é informada (`key=None`), o B-FAST executa o fluxo padrão sem criptografia com **0.00% de overhead**.
* **Autenticidade Anti-Adulteração**: Todo payload e frame em streaming cifrado possui verificação criptográfica de integridade. Qualquer pacote corrompido ou adulterado é rejeitado imediatamente (`AuthenticationError`) antes da decodificação.
* **Compatível com Compressão**: Opera de forma transparente em conjunto com a compressão adaptativa do B-FAST (`compress=True` ou `compress=False`).

---

## 🐍 Uso em Python

### 1. Geração de Chaves e Serialização Básica

Use `b_fast.generate_key()` para gerar uma chave criptograficamente segura ou forneça sua própria chave em `bytes`:

```python
import b_fast

# Gera chave criptograficamente segura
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

Se houver tentativa de decodificação sem a chave, com chave inválida ou com payload adulterado, `b_fast.AuthenticationError` é lançada:

```python
# Sem chave
b_fast.decode(encrypted_bytes)
# Lança: b_fast.AuthenticationError

# Payload adulterado
tampered = bytearray(encrypted_bytes)
tampered[-1] ^= 0x01
b_fast.decode(bytes(tampered), key=key)
# Lança: b_fast.AuthenticationError
```

---

### 2. Criptografia Ponta a Ponta com FastAPI

Proteja respostas HTTP sensíveis diretamente no nível da aplicação com `BFastResponse` e `BFastStreamingResponse`:

```python
from fastapi import FastAPI
import b_fast
from b_fast import BFastResponse, BFastStreamingResponse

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

@app.get("/api/ticks/stream")
def stream_ticks():
    return BFastStreamingResponse(gerador_de_dados(), key=CLIENT_SECRET_KEY)
```

---

### 3. Streaming Cifrado & WebSockets

`BFastStreamEncoder` e `BFastStreamDecoder` suportam cifragem por frame em streams contínuos e WebSockets:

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

O pacote `bfast-client` suporta Encrypted Wire nativamente em **Navegadores**, **Web Workers**, **Node.js**, **Bun** e **Deno** com zero dependências externas.

### 1. Fetch Transparente com Decodificação (`bfastFetch`)

```typescript
import { bfastFetch } from 'bfast-client';

const CLIENT_KEY = new Uint8Array([/* bytes da chave secreta */]);

// Faz o download e decifra automaticamente o payload no cliente
const account = await bfastFetch('/api/usuario/saldo', {
    decryptKey: CLIENT_KEY,
});

console.log(account.balance); // 98450.20
```

### 2. Controle Manual de Baixo Nível (`BFastEncoder` / `BFastDecoder`)

!!! note "Quando usar controle manual"
    Utilize `BFastEncoder`, `BFastDecoder` e `BFastStreamDecoder` diretamente apenas quando buscar controle cirúrgico de baixo nível sobre buffers binários (como canais WebSocket customizados, redes P2P ou pipelines dedicados). Para requisições HTTP, prefira `bfastFetch`.

```typescript
import { BFastDecoder, BFastEncoder, BFastStreamDecoder, generateKey } from 'bfast-client';

// Gera chave secreta
const key = generateKey();

// Codifica e cifra
const encoder = new BFastEncoder();
const encryptedBytes = encoder.encode({ segredo: "confidencial" }, { key });

// Decifra e decodifica
const decoder = new BFastDecoder();
const result = decoder.decode(encryptedBytes, { key });
console.log(result.segredo); // "confidencial"

// Decoder em streaming cifrado (WebSockets / SSE)
const streamDecoder = new BFastStreamDecoder({ key });
function onWebSocketChunk(chunk: Uint8Array) {
    const frames = streamDecoder.feed(chunk);
    for (const frame of frames) {
        console.log("Frame em tempo real decifrado:", frame);
    }
}
```
