/**
 * B-FAST: Arrow C Data & Columnar Table Frontend Integration Example.
 * 
 * 💡 NOTA IMPORTANTE:
 * Se a sua aplicação utiliza o modo automático (`import 'bfast-client/auto'`),
 * você NÃO precisa fazer decodificação manual nem reescrever chamadas: qualquer
 * `fetch()` nativo com `response.json()` já negocia e decodifica B-FAST automaticamente!
 * 
 * O `BFastTable` demonstrado abaixo destina-se EXCLUSIVAMENTE a casos de uso
 * avançados onde você deseja controle manual cirúrgico (ex: extrair TypedArrays
 * diretamente para shaders e buffers de GPU/WebGL sem alocar objetos no heap JS).
 * 
 * Requer:
 *     npm install bfast-client
 */

import { BFastTable } from 'bfast-client/table';
import { BFastEncoder } from 'bfast-client';

// ------------------------------------------------------------------
// 1. Consuming Full DataFrame from FastAPI Server (Fetch or Buffer)
// ------------------------------------------------------------------
async function consumeFullDataFrame(buffer: ArrayBuffer | Uint8Array) {
    console.log('\n--- 1. Processing DataFrame with BFastTable ---');
    const start = performance.now();

    // Zero-GC decode directly into contiguous columnar memory
    const table = BFastTable.from(buffer);
    const parseTime = performance.now() - start;

    console.log(`⚡ Decoded ${table.rowCount.toLocaleString()} rows in ${parseTime.toFixed(2)}ms`);
    console.log(`📋 Available Columns:`, table.columnNames);

    // Hardware-ready TypedArray views
    const prices = table.getFloat64Array('price');
    const volumes = table.getFloat32Array('volume'); // Float32 view for GPU shaders
    const timestamps = table.getBigInt64Array('timestamp');

    console.log(`📈 First 3 prices:`, [prices[0], prices[1], prices[2]]);
    console.log(`📊 First 3 volumes:`, [volumes[0], volumes[1], volumes[2]]);
    console.log(`⏱️ First timestamp:`, timestamps[0]);

    // Vectorized Aggregations
    console.log(`💰 Max Price:`, table.aggregate('price', 'max'));
    console.log(`📦 Avg Volume:`, table.aggregate('volume', 'avg'));

    // --------------------------------------------------------------
    // 2. Hardware-Accelerated Visualization Adapters
    // --------------------------------------------------------------
    console.log('\n--- 2. WebGL / GPU Visualization Adapters ---');

    // A. Apache ECharts (Dataset API)
    const echartsDataset = table.toECharts(['timestamp', 'price', 'volume']);
    console.log(`✓ ECharts Dataset ready with dimensions:`, echartsDataset.dimensions);

    // B. Deck.gl (Direct Binary Attribute Buffers for GPU)
    const deckglData = table.toDeckGL({
        getPosition: { column: 'price', size: 1, type: 'float32' },
        getColor: { column: 'trades', size: 1, type: 'uint8' },
        getWeight: { column: 'volume', size: 1, type: 'float32' },
    });
    console.log(`✓ Deck.gl Binary Layer ready (Length: ${deckglData.length})`);

    // C. Plotly.js (WebGL ScatterGL format)
    const plotlyTrace = table.toPlotly(['timestamp', 'price']);
    console.log(`✓ Plotly Trace ready with points:`, plotlyTrace['price'].length);

    table.free();
}

// ------------------------------------------------------------------
// 3. Streaming Chunks Concatenation (Progressive Ingestion)
// ------------------------------------------------------------------
async function simulateStreamingChunks() {
    console.log('\n--- 3. Streaming Chunk Concatenation (table.append) ---');

    // Simulate 3 consecutive chunks received from network stream
    const chunk1 = BFastEncoder.encode([
        { timestamp: 1000n, price: 101.5, volume: 50.0 },
        { timestamp: 1001n, price: 102.0, volume: 60.0 },
    ]);
    const chunk2 = BFastEncoder.encode([
        { timestamp: 1002n, price: 102.8, volume: 55.0 },
        { timestamp: 1003n, price: 103.1, volume: 70.0 },
    ]);
    const chunk3 = BFastEncoder.encode([
        { timestamp: 1004n, price: 103.5, volume: 65.0 },
    ]);

    const t1 = BFastTable.from(chunk1);
    const t2 = BFastTable.from(chunk2);
    const t3 = BFastTable.from(chunk3);

    // Concat all chunks into a unified zero-copy table
    const combined = BFastTable.concat([t1, t2, t3]);
    console.log(`⚡ Consolidated Table Row Count: ${combined.rowCount}`);
    console.log(`📈 All Prices in Order:`, Array.from(combined.getFloat64Array('price')));

    t1.free();
    t2.free();
    t3.free();
    combined.free();
}

// ------------------------------------------------------------------
// Main Execution
// ------------------------------------------------------------------
async function main() {
    console.log('=' .repeat(70));
    console.log('⚡ B-FAST: Arrow C Data & BFastTable TypeScript Client Demo');
    console.log('=' .repeat(70));

    // Create a sample synthetic payload representing an Arrow DataFrame
    const sampleRows = Array.from({ length: 50_000 }, (_, i) => ({
        timestamp: BigInt(1700000000000 + i * 100),
        price: 100.0 + (i * 0.05),
        volume: (i * 37) % 5000 + 100,
        trades: (i % 30) + 1,
        symbol: i % 2 === 0 ? 'BTC-USD' : 'ETH-USD',
    }));

    const encoded = BFastEncoder.encode(sampleRows, { compress: false });

    await consumeFullDataFrame(encoded);
    await simulateStreamingChunks();

    console.log('\n' + '=' .repeat(70));
    console.log('✅ Demo executed successfully.');
    console.log('=' .repeat(70));
}

main().catch(console.error);
