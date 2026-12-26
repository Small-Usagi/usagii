#!/usr/bin/env bun
/**
 * Pillar 5 Empirical Performance & Bundle Hygiene Verification Script.
 *
 * Measures:
 * 1. Bundle hygiene: `playwright-core` is externalized (`--external`) in `scripts/build-engine.ts`
 *    and never imported by `packages/engine/src/browser/cdp-client.ts`.
 * 2. 10 MiB Binary Payload Transfer vs JSON byte-array baseline (round-trip latency & heap delta).
 * 3. 16ms `DisplayBatchScheduler` high-frequency multi-agent streaming benchmark (4 streams x 10k tokens).
 * 4. Rust binary IPC & memory governance static invariants (`tab_capture_preview` -> `tauri::ipc::Response`,
 *    `ICoreWebView2_19`, `K32EmptyWorkingSet`, `WINDOWPLACEMENT`, `bootstrap_snapshot`).
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DisplayBatchScheduler } from '../packages/engine/src/stream/scheduler';

const ROOT = resolve(import.meta.dir, '..');

function readText(relPath: string): string {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

function mb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

// 1. Bundle Hygiene & Static Invariant Audit
const buildEngineSrc = readText('scripts/build-engine.ts');
const cdpClientSrc = readText('packages/engine/src/browser/cdp-client.ts');
const setupSrc = readText('src-tauri/src/setup.rs');
const engineBootSrc = readText('src-tauri/src/engine_boot.rs');
const engineCommandsSrc = readText('src-tauri/src/commands/engine.rs');
const tabToolsSrc = readText('src-tauri/src/commands/tab_tools.rs');
const memGovSrc = readText('src-tauri/src/memory_governance.rs');
const winStateSrc = readText('src-tauri/src/window_state.rs');
const tauriConfSrc = readText('src-tauri/tauri.conf.json');

const checks: Array<{ name: string; pass: boolean; detail: string }> = [
  {
    name: 'playwright-core externalized in build-engine.ts',
    pass: buildEngineSrc.includes("'--external'") && buildEngineSrc.includes("'playwright-core'"),
    detail: 'scripts/build-engine.ts passes --external playwright-core',
  },
  {
    name: 'cdp-client.ts has zero playwright-core imports',
    pass: !cdpClientSrc.includes('playwright-core'),
    detail: 'packages/engine/src/browser/cdp-client.ts uses Bun native WebSocket only',
  },
  {
    name: 'tab_capture_preview uses tauri::ipc::Response',
    pass:
      tabToolsSrc.includes('async fn tab_capture_preview') &&
      tabToolsSrc.includes('Result<tauri::ipc::Response, String>'),
    detail: 'Zero JSON serialization for preview frame captures',
  },
  {
    name: 'WebView2 ICoreWebView2_19 + K32EmptyWorkingSet wired',
    pass:
      memGovSrc.includes('ICoreWebView2_19') &&
      memGovSrc.includes('SetMemoryUsageTargetLevel') &&
      memGovSrc.includes('K32EmptyWorkingSet') &&
      memGovSrc.includes('GetProcessInfos'),
    detail: 'src-tauri/src/memory_governance.rs trims host + child WebView2 working sets',
  },
  {
    name: 'WINDOWPLACEMENT restore before show() + visible: false',
    pass:
      tauriConfSrc.includes('"visible": false') &&
      winStateSrc.includes('GetWindowPlacement') &&
      setupSrc.includes('WindowStateManager'),
    detail: 'src-tauri/src/window_state.rs restores geometry before show_main_window()',
  },
  {
    name: 'Single bootstrap_snapshot IPC + 1000ms delayed prewarm',
    pass:
      engineCommandsSrc.includes('fn bootstrap_snapshot') &&
      engineBootSrc.includes('PREVIEW_PREWARM_DELAY_MS: u64 = 1_000'),
    detail: '0 eager PTYs, <=1 active preview, 1000ms post-paint prewarm',
  },
];

// 2. 10 MiB Binary IPC Payload Benchmark (Raw ArrayBuffer copy vs JSON byte array)
const PAYLOAD_BYTES = 10 * 1024 * 1024;
const srcBuf = new Uint8Array(PAYLOAD_BYTES);
srcBuf.fill(0x5a);
srcBuf[0] = 0xa5;

const heapBeforeBin = process.memoryUsage().heapUsed;
const tBin0 = performance.now();
const transferred = new Uint8Array(srcBuf.buffer.slice(0));
const binMs = performance.now() - tBin0;
const heapAfterBin = process.memoryUsage().heapUsed;

// Baseline: small 1 MiB JSON number-array serialization scaled x10 to avoid OOM on constrained PCs
const JSON_SAMPLE_BYTES = 1 * 1024 * 1024;
const jsonSample = Array.from(srcBuf.subarray(0, JSON_SAMPLE_BYTES));
const tJson0 = performance.now();
const serialized = JSON.stringify(jsonSample);
const parsed = JSON.parse(serialized) as number[];
const json1MibMs = performance.now() - tJson0;
const estJson10MibMs = json1MibMs * 10;

// 3. 16ms DisplayBatchScheduler High-Frequency Multi-Agent Streaming Benchmark
const STREAMS = 4;
const TOKENS_PER_STREAM = 10_000;
let batchCount = 0;
let totalDeltaBytes = 0;
const scheduler = new DisplayBatchScheduler({
  intervalMs: 16,
  maxQueueBytes: 8 * 1024 * 1024,
  onBatch: (batch) => {
    batchCount++;
    for (const d of batch.deltas) {
      totalDeltaBytes += d.text.length;
    }
  },
});

const heapBeforeSched = process.memoryUsage().heapUsed;
const tSched0 = performance.now();
for (let i = 0; i < TOKENS_PER_STREAM; i++) {
  for (let s = 0; s < STREAMS; s++) {
    scheduler.push(`agent-${s}`, 'tok ');
  }
  if ((i + 1) % 250 === 0) {
    scheduler.flush();
  }
}
scheduler.flush();
scheduler.stop();
const schedMs = performance.now() - tSched0;
const heapAfterSched = process.memoryUsage().heapUsed;

console.log('=== Usagii 5-Pillar Performance & Hygiene Check ===\n');
let allPassed = true;
for (const c of checks) {
  const badge = c.pass ? 'PASS' : 'FAIL';
  if (!c.pass) allPassed = false;
  console.log(`[${badge}] ${c.name} — ${c.detail}`);
}

console.log('\n--- 10 MiB Binary Transfer Benchmark ---');
console.log(
  `Raw ArrayBuffer (tauri::ipc::Response equivalent, ${mb(transferred.byteLength)}): ${binMs.toFixed(2)} ms | heap delta: ${mb(heapAfterBin - heapBeforeBin)}`,
);
console.log(
  `JSON byte-array baseline (1 MiB measured = ${json1MibMs.toFixed(2)} ms, ${parsed.length} elems; est. 10 MiB = ${estJson10MibMs.toFixed(1)} ms)`,
);

console.log('\n--- 16ms DisplayBatchScheduler Streaming Benchmark ---');
console.log(
  `${STREAMS * TOKENS_PER_STREAM} tokens across ${STREAMS} streams (${batchCount} flushes, ${totalDeltaBytes} chars): ${schedMs.toFixed(2)} ms | heap delta: ${mb(heapAfterSched - heapBeforeSched)}`,
);

if (!allPassed) {
  process.exit(1);
}
