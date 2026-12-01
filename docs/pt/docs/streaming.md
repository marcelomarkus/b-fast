# 🌊 Protocolo de Streaming HTTP & Integração MCP

O B-FAST inclui um protocolo nativo de streaming binário projetado para feeds de dados contínuos e de baixa latência sobre HTTP/1.1 (Chunked Transfer) e HTTP/2 / HTTP/3 (Streaming DATA Frames).

Ele serve como base para dashboards em tempo real, pipelines de telemetria IoT e streaming de ferramentas do **Model Context Protocol (MCP)** para agentes de IA.

---

## 🚀 Principais Vantagens

<div class="grid cards" markdown>

-   __⚡ Ultra-Baixa Latência__

    ---

    Latência de apenas **139.2 µs** por frame único e **11.8 ms** para decodificar 1.000 frames (~85.000 frames/s).

-   __🧠 Processamento de Chunks em O(1)__

    ---

    Máquina de estados adaptativa que gerencia a fragmentação de pacotes de rede sem realocações excessivas de memória.

-   __🤖 Suporte Nativo ao MCP__

    ---

    Integração direta com o transporte Streamable HTTP do Model Context Protocol da Anthropic.

-   __🛡️ Proteção Integrada Contra DoS__

    ---

    Parâmetro configurável `max_frame_size` que protege serviços contra payloads gigantes ou corrompidos.

</div>

---

## 📡 Arquitetura de Streaming

O B-FAST adota uma arquitetura de streaming de alta eficiência (`application/x-bfast-stream`) projetada para transmissão contínua de chunks sobre HTTP padrão:

- **Entrega Incremental**: Cada item é serializado e transmitido imediatamente assim que gerado, sem acúmulo desnecessário de memória no servidor.
- **Framing Automático**: O protocolo gerencia fronteiras de pacotes e remonta fragmentos de rede de forma transparente para o cliente.
- **Finalização Graciosa**: O fluxo sinaliza o encerramento natural ao final da iteração, permitindo aos clientes fechar conexões de forma limpa.

### Ciclo de Vida do Stream

```mermaid
sequenceDiagram
    autonumber
    participant Client as Cliente (TypeScript / Python)
    participant Server as FastAPI / BFastServer

    Client->>Server: GET /events/stream (Accept: application/x-bfast-stream)
    Server-->>Client: 200 OK (Content-Type: application/x-bfast-stream)
    Note over Server,Client: Handshake do Stream
    
    loop Eventos em Tempo Real
        Server-->>Client: Frame de Dados do Evento
        Client->>Client: Decodificação Instantânea
    end

    Server-->>Client: Marcador de Fim de Stream
    Note over Client: Encerramento Gracioso do Stream
```

---

## 🐍 Backend: Integração com FastAPI

O B-FAST disponibiliza `BFastStreamingResponse`, uma resposta de streaming pronta para uso que serializa dados sob demanda.

### Exemplo com Gerador Assíncrono

```python
import asyncio
from typing import AsyncGenerator
from fastapi import FastAPI
from b_fast import BFastStreamingResponse

app = FastAPI(title="B-FAST Streaming API")

async def event_generator() -> AsyncGenerator[dict, None]:
    for i in range(100):
        await asyncio.sleep(0.01)  # Simula dados em tempo real
        yield {
            "event_id": i,
            "metric": "cpu_usage",
            "value": 42.5 + i * 0.1,
            "status": "ok"
        }

@app.get("/events/stream")
async def stream_metrics():
    return BFastStreamingResponse(
        event_generator(),
        compress=False  # Ultra-baixa latência sem overhead de compressão
    )
```

!!! tip "Quando usar compressão no streaming"
    Para eventos pequenos de altíssima frequência (< 1KB), mantenha `compress=False` para evitar custo de CPU. Para frames de telemetria maiores (> 10KB), passe `compress=True` para economizar até 89% de banda de rede.

---

## 🤖 Integração com Model Context Protocol (MCP)

O B-FAST integra-se com o **Model Context Protocol (MCP)**, permitindo que agentes de IA façam streaming de saídas de ferramentas estruturadas com mínima latência.

```python
from b_fast.mcp import (
    is_bfast_stream_requested,
    stream_mcp_async_tool_results,
    wrap_mcp_tool_output,
)
from fastapi import FastAPI, Request

app = FastAPI()

@app.post("/mcp/tools/execute")
async def execute_tool(request: Request):
    # Verifica se o cliente negociou streaming binário B-FAST
    if is_bfast_stream_requested(request):
        async def tool_stream():
            for step in range(10):
                yield {"step": step, "progress": f"{step * 10}%", "data": [1.0, 2.0]}
        
        return stream_mcp_async_tool_results(tool_stream(), request=request)
    
    # Fallback para saída JSON padrão
    return {"status": "standard json output"}
```

---

## 💻 Frontend: Cliente TypeScript / JavaScript

O pacote `bfast-client` oferece `BFastStreamDecoder` e `decodeReadableStream` para decodificar streams fragmentados no navegador e no Node.js.

### Navegador (Fetch API com `ReadableStream`)

=== "Gerador Assíncrono (`decodeReadableStream`)"

    ```typescript
    import { decodeReadableStream } from "bfast-client";

    async function streamEvents() {
        const response = await fetch("/events/stream", {
            headers: { "Accept": "application/x-bfast-stream" }
        });

        if (!response.body) return;

        // Processa automaticamente chunks fragmentados em objetos decodificados
        for await (const event of decodeReadableStream(response.body)) {
            console.log("Evento recebido:", event);
        }
        
        console.log("Stream finalizado com sucesso!");
    }
    ```

=== "Alimentação Manual (`BFastStreamDecoder`)"

    ```typescript
    import { BFastStreamDecoder } from "bfast-client";

    const decoder = new BFastStreamDecoder();

    // Em um manipulador onmessage de WebSocket ou transporte personalizado:
    socket.onmessage = (event) => {
        const chunk = new Uint8Array(event.data);
        const items = decoder.feed(chunk);
        
        for (const item of items) {
            handleEvent(item);
        }

        if (decoder.isEos()) {
            console.log("Stream atingiu End-of-Stream");
        }
    };
    ```

### Node.js (Stream Pipeline)

```typescript
import { decodeNodeStream } from "bfast-client";
import http from "node:http";

http.get("http://localhost:8000/events/stream", async (res) => {
    for await (const record of decodeNodeStream(res)) {
        console.log("Registro:", record);
    }
});
```

---

## 📊 Benchmarks de Streaming

Medição em hardware padrão sobre 1.000 frames estruturados:

| Cenário | Tempo (ms) | Throughput | Latência por Frame |
| :--- | :---: | :---: | :---: |
| **Chunks Alinhados (1KB)** | **11.8 ms** | **~85.000 frames/s** | **139.2 µs** |
| **Chunks Fragmentados (MTU Aleatório)** | **13.6 ms** | **~73.500 frames/s** | **152.0 µs** |
| **Vazão Contínua Sustentada** | — | **> 12.500 frames/s** | **Tempo Real** |

!!! note "Tratamento de Pacotes Fragmentados"
    O `BFastStreamDecoder` remonta e decodifica automaticamente frames parciais fragmentados entre pacotes de rede sem exigir remontagem manual.

---

## 🔒 Encrypted Wire: Criptografia Ponta a Ponta na Aplicação (E2EE)

Embora o HTTPS/TLS padrão proteja o tráfego na internet pública, praticamente toda arquitetura moderna em nuvem **termina o TLS na borda** (Cloudflare, AWS ALB, Nginx, Kubernetes Ingress Controller). Após o proxy, o tráfego flui sem criptografia pela rede interna da VPC ou é exposto a agregadores de logs corporativos (Datadog, Splunk, CloudWatch).

O B-FAST introduz o **Encrypted Wire**, oferecendo **Criptografia Ponta a Ponta a Nível de Aplicação (Application-Layer E2EE)** com o padrão militar **ChaCha20-Poly1305 AEAD** (o mesmo adotado pelo WireGuard e TLS 1.3):

* **O Paradigma do Proxy Cego (The Blind Proxy Paradigm)**: Proxies de borda roteiam cabeçalhos HTTP e realizam balanceamento normalmente, mas o corpo binário da requisição permanece indecifrável e seguro.
* **Integridade Anti-Adulteração (Poly1305)**: Qualquer alteração de um único bit no pacote é detectada e rejeitada instantaneamente antes da alocação de memória ou desserialização.
* **Aceleração SIMD em Rust**: Impulsionado por instruções vetoriais da CPU (AVX2/NEON), cifrando e decifrando a mais de **2.5 GB/s** com impacto sub-milissegundo.

> [!NOTE]
> **100% Opcional (Opt-In)**: O caminho padrão do B-FAST opera sem criptografia para velocidade máxima absoluta (0.00% de regressão). A criptografia só é ativada quando uma chave de 32 bytes for explicitamente informada.

### Backend Python (FastAPI / Streaming)

```python
import b_fast
from b_fast.integration import BFastResponse, BFastStreamingResponse

# Gera ou recebe uma chave secreta segura de 32 bytes (256 bits)
key = b_fast.generate_key()

# 1. Resposta Única Criptografada
@app.get("/api/ledger")
def get_ledger():
    return BFastResponse(dados_sensiveis, key=key)

# 2. Streaming Contínuo Criptografado
@app.get("/api/ticks/stream")
def stream_ticks():
    return BFastStreamingResponse(gerador_de_dados(), key=key)
```

### Cliente TypeScript / Navegador

```typescript
import { bfastFetch, BFastStreamDecoder, generateKey } from 'bfast-client';

const key = ...; // Uint8Array de 32 bytes

// 1. Fetch Criptografado Transparente
const data = await bfastFetch('/api/ledger', { decryptKey: key });

// 2. Decodificação de Stream Criptografado
const decoder = new BFastStreamDecoder({ key });
for await (const chunk of response.body) {
    const items = decoder.feed(chunk);
    // Processa os itens verificados...
}
```
