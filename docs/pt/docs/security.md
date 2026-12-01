# 🔒 Encrypted Wire: Criptografia Ponta a Ponta a Nível de Aplicação (Application-Layer E2EE)

O B-FAST oferece o **Encrypted Wire** nativo, trazendo **Criptografia Autenticada Ponta a Ponta a Nível de Aplicação (Application-Layer E2EE)** para todos os frameworks, motores de DataFrame, Web Workers e transportes de streaming em Python e TypeScript.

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

## ⚡ Dois Modos de Uso (Mais `0.00%` por Padrão)

O Encrypted Wire é **100% opcional**. Quando desativado (padrão), o B-FAST executa o caminho padrão sem criptografia com **0.00% de overhead**. Quando ativado, você pode escolher entre dois modos em todo o ecossistema:

1. **Modo Automático Zero-Config (`encrypt="auto"`) ⭐ *Recomendado***: Negociação automática de sessão efêmera sem precisar distribuir chaves manualmente.
2. **Modo com Chave Explícita (`key=...`)**: Forneça sua própria chave estática ou função dinâmica por usuário/tenant (`key=lambda req: ...`).

---

## 🚀 1. Recomendado: Auto-E2EE Zero-Config (`encrypt="auto"`) ⭐

Adicione **um parâmetro** no backend e **um import** no frontend — todas as chamadas `fetch()` existentes passam a negociar criptografia ponta a ponta automaticamente, sem reescrever rotas:

### Backend (FastAPI / Starlette)

```python
from fastapi import FastAPI
from b_fast.fastapi import BFastMiddleware

app = FastAPI()

# Ativa E2EE automático a nível de aplicação em todas as rotas JSON
app.add_middleware(BFastMiddleware, compress=True, encrypt="auto")


@app.get("/api/usuario/saldo")
def get_saldo():
    return {"user_id": "usr_42", "balance": 98450.20, "currency": "BRL"}
```

Você também pode ativar `encrypt="auto"` por rota em `BFastResponse` e `BFastStreamingResponse`:

```python
from b_fast import BFastResponse, BFastStreamingResponse

@app.get("/api/extrato")
def get_extrato():
    return BFastResponse({"balance": 98450.20}, encrypt="auto")

@app.get("/api/ticks/stream")
def stream_ticks():
    return BFastStreamingResponse(gerador_de_dados(), encrypt="auto")
```

### Backend (Django & Django Ninja)

```python
# settings.py
MIDDLEWARE = [
    "b_fast.django.BFastDjangoMiddleware",
    # ...
]
BFAST_ENCRYPT = "auto"
```

Ou por view com `BFastHttpResponse`, `BFastStreamingHttpResponse` e `BFastRenderer` (Django Ninja):

```python
from b_fast.django import BFastHttpResponse, BFastStreamingHttpResponse, BFastRenderer

def saldo_view(request):
    return BFastHttpResponse({"balance": 98450.20}, encrypt="auto", request=request)
```

### Frontend (`bfast-client/auto`)

```typescript
// Adicione uma única vez na entrada da aplicação (main.ts / index.tsx)
import 'bfast-client/auto';

// Todas as chamadas fetch() negociam E2EE e decifram de forma 100% transparente!
const response = await fetch('/api/usuario/saldo');
const account = await response.json();
console.log(account.balance); // 98450.20
```

Para também cifrar automaticamente os corpos de requisições `POST` / `PUT` / `PATCH` em JSON:

```typescript
import { configureBFastAuto } from 'bfast-client/auto';

configureBFastAuto({ encryptRequests: true });
```

---

## 🔑 2. Modo com Chave Explícita (`key=...`)

Para chaves pré-compartilhadas, derivadas de sessão do usuário ou isolamento multi-tenant, informe `key` diretamente:

### Frameworks Python & Data Science

```python
import b_fast
from b_fast import (
    BFastMiddleware,
    BFastResponse,
    BFastSocketStreamer,
    encode_dataframe,
    decode_dataframe,
    encode_mcp_resource,
    decode_mcp_resource,
)

key = b_fast.generate_key()

# 1. Chave fixa ou função dinâmica por requisição no FastAPI / Django
app.add_middleware(BFastMiddleware, key=key)
# Ou dinâmica por tenant:
# app.add_middleware(BFastMiddleware, key=lambda req: get_tenant_key(req))

# 2. DataFrames Polars, Pandas & PyArrow
encrypted_df = encode_dataframe(df, orient="records", key=key)
restored_df = decode_dataframe(encrypted_df, engine="polars", key=key)

# 3. Recursos de Agentes MCP & FastMCP
mcp_items = encode_mcp_resource({"receita": 900000}, key=key)
decoded_mcp = decode_mcp_resource(mcp_items, key=key)

# 4. Streaming Direto em Sockets Nativos
with BFastSocketStreamer(sock, native=True, key=key) as streamer:
    streamer.stream(registros)
```

### Ecossistema TypeScript (`auto`, `bfastFetch`, Workers, `BFastTable`, Streams)

```typescript
import { configureBFastAuto } from 'bfast-client/auto';
import { bfastFetch, bfastStreamFetch, BFastTable } from 'bfast-client';
import { bfastFetchWorker } from 'bfast-client/worker';

// Opção A: Configurar chave explícita global no bfast-client/auto
configureBFastAuto({ key: CLIENT_KEY });

// Opção B: Helpers dedicados (todos suportam Auto-E2EE por padrão E decryptKey explícita)
const data = await bfastFetch('/api/extrato', { decryptKey: CLIENT_KEY });
const heavyData = await bfastFetchWorker('/api/analytics', { decryptKey: CLIENT_KEY });
const table = await BFastTable.fetch('/api/dataframe', { decryptKey: CLIENT_KEY });

for await (const tick of bfastStreamFetch('/api/ticks/stream', { decryptKey: CLIENT_KEY })) {
    console.log(tick);
}
```

---

## 🛠️ 3. Controle Manual de Baixo Nível (Transportes Customizados & P2P)

!!! important "Você precisa de implementação manual?"
    Se você utiliza `bfast-client/auto` (ou `bfastFetch`, `bfastFetchWorker`, `BFastTable.fetch`, `bfastStreamFetch`), **você NÃO precisa escrever código manual de codificação/decodificação**. As APIs abaixo são destinadas exclusivamente a quem busca controle cirúrgico de baixo nível (WebSockets brutos, redes P2P, pipelines customizados ou integração em Flask/Litestar/aiohttp).

### Primitivos Python & Negociação em Outros Frameworks

```python
import b_fast

# Cifragem, decifragem e Lazy View direta
key = b_fast.generate_key()
encrypted = b_fast.encode({"conta": "ACC-01", "saldo": 1250000.75}, key=key)
decoded = b_fast.decode(encrypted, key=key)
lazy_view = b_fast.decode_lazy(encrypted, key=key)

# Troca de chaves efêmeras para canais P2P / WebSockets customizados
priv_a, pub_a = b_fast.generate_keypair()
priv_b, pub_b = b_fast.generate_keypair()
shared_a = b_fast.derive_shared_key(priv_a, pub_b, is_initiator=True)
shared_b = b_fast.derive_shared_key(priv_b, pub_a, is_initiator=False)
assert shared_a == shared_b

# Negociação agnóstica de framework HTTP (Flask, Quart, Litestar, aiohttp)
active_key, extra_headers = b_fast.resolve_encryption_context(request.headers, encrypt="auto")
```

### Buffers de Baixo Nível em TypeScript

```typescript
import {
    BFastDecoder,
    BFastEncoder,
    BFastStreamDecoder,
    BFastTable,
    generateKey,
    generateKeyPair,
    deriveSharedKey,
} from 'bfast-client';
import { decodeInWorker } from 'bfast-client/worker';

const key = generateKey();

// Encode/decode direto em buffers
const encryptedBytes = BFastEncoder.encode({ segredo: 'confidencial' }, { key });
const result = BFastDecoder.decode(encryptedBytes, { key });

// Decifragem + decode fora da main thread (Web Worker)
const workerResult = await decodeInWorker(encryptedBytes, { key });

// Decifragem colunar direto para TypedArrays WebGL
const table = BFastTable.from(encryptedTableBytes, { key });
const prices = table.getFloat64Array('price');

// Decodificação de frames em WebSocket bruto
const streamDecoder = new BFastStreamDecoder({ key });
const frames = streamDecoder.feed(incomingWebSocketChunk);
```
