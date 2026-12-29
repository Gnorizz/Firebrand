/**
 * FIREBRAND Stage 7 — Honest Runtime Capability Probing.
 *
 * Detects actual browser/host capabilities required by external chess engines
 * (WebAssembly, SIMD, Web Workers, SharedArrayBuffer, COOP/COEP isolation,
 * Web Crypto SHA-256, IndexedDB, localStorage, and WebGPU adapter availability).
 *
 * Never assumes or fabricates capabilities.
 */

import type {RuntimeCapabilitiesSnapshot} from './engineManagerTypes';

// Minimal valid WASM module containing a v128.const SIMD instruction (0xfd 0x0c).
// Standard feature-detect probe from WebAssembly SIMD specification.
const WASM_SIMD_PROBE_BYTES = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
  0x03, 0x02, 0x01, 0x00,
  0x0a, 0x0a, 0x01, 0x08, 0x00, 0x41, 0x00, 0xfd, 0x0f, 0xfd, 0x62, 0x0b,
]);

function detectEnvironment(): RuntimeCapabilitiesSnapshot['environment'] {
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    return 'browser';
  }
  if (
    typeof process !== 'undefined' &&
    typeof process.versions === 'object' &&
    typeof process.versions?.node === 'string'
  ) {
    return 'node';
  }
  return 'unknown';
}

function checkLocalStorage(): boolean {
  try {
    return (
      typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
    );
  } catch {
    return false;
  }
}

function checkWebAssemblySimd(): boolean {
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.validate !== 'function') {
      return false;
    }
    return WebAssembly.validate(WASM_SIMD_PROBE_BYTES);
  } catch {
    return false;
  }
}

function checkWebCryptoDigest(): boolean {
  try {
    return Boolean(
      typeof globalThis.crypto !== 'undefined' &&
        globalThis.crypto.subtle &&
        typeof globalThis.crypto.subtle.digest === 'function',
    );
  } catch {
    return false;
  }
}

function checkIndexedDb(): boolean {
  try {
    return typeof globalThis.indexedDB !== 'undefined';
  } catch {
    return false;
  }
}

async function probeWebGpu(): Promise<{
  apiPresent: boolean;
  adapterAvailable: boolean | null;
  note: string;
}> {
  try {
    if (typeof navigator === 'undefined') {
      return {
        apiPresent: false,
        adapterAvailable: false,
        note: 'Navigator API is unavailable in this environment.',
      };
    }
    const navWithGpu = navigator as Navigator & {
      gpu?: {requestAdapter?: () => Promise<unknown | null>};
    };
    if (!navWithGpu.gpu || typeof navWithGpu.gpu.requestAdapter !== 'function') {
      return {
        apiPresent: false,
        adapterAvailable: false,
        note: 'WebGPU API (navigator.gpu) is not exposed in this browser/runtime.',
      };
    }

    const timeout = new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), 1500);
    });
    const adapter = await Promise.race([
      navWithGpu.gpu.requestAdapter().catch(() => null),
      timeout,
    ]);
    if (adapter) {
      return {
        apiPresent: true,
        adapterAvailable: true,
        note: 'WebGPU API present and GPU adapter successfully acquired.',
      };
    }
    return {
      apiPresent: true,
      adapterAvailable: false,
      note: 'WebGPU API present, but no usable GPU adapter was returned (blocked, unsupported driver, or headless host).',
    };
  } catch (err) {
    return {
      apiPresent: true,
      adapterAvailable: false,
      note:
        err instanceof Error
          ? `WebGPU probe failed: ${err.message}`
          : 'WebGPU probe failed unexpectedly.',
    };
  }
}

export function probeRuntimeCapabilitiesSync(): RuntimeCapabilitiesSnapshot {
  const environment = detectEnvironment();
  const webAssemblySupported = typeof WebAssembly !== 'undefined';
  const webAssemblySimdSupported = checkWebAssemblySimd();
  const webWorkerSupported = typeof Worker !== 'undefined';
  const sharedArrayBufferSupported = typeof SharedArrayBuffer !== 'undefined';
  const crossOriginIsolated = Boolean(
    typeof globalThis.crossOriginIsolated === 'boolean' &&
      globalThis.crossOriginIsolated,
  );
  const webCryptoDigestSupported = checkWebCryptoDigest();
  const indexedDbSupported = checkIndexedDb();
  const localStorageSupported = checkLocalStorage();
  const hardwareConcurrency =
    typeof navigator !== 'undefined' &&
    typeof navigator.hardwareConcurrency === 'number' &&
    Number.isFinite(navigator.hardwareConcurrency)
      ? navigator.hardwareConcurrency
      : null;

  const navWithGpu =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & {gpu?: unknown})
      : null;
  const webGpuApiPresent = Boolean(navWithGpu?.gpu);

  const multiThreadWasmReady =
    webAssemblySupported &&
    webWorkerSupported &&
    sharedArrayBufferSupported &&
    crossOriginIsolated;

  let multiThreadBlocker: string | null = null;
  if (!multiThreadWasmReady) {
    const missing: string[] = [];
    if (!webAssemblySupported) missing.push('WebAssembly');
    if (!webWorkerSupported) missing.push('Web Workers');
    if (!crossOriginIsolated) missing.push('Cross-Origin Isolation (COOP/COEP headers)');
    if (!sharedArrayBufferSupported) missing.push('SharedArrayBuffer');
    multiThreadBlocker = `Multi-threaded pthread WASM unavailable: missing ${missing.join(', ')}. Single-threaded WASM engines do not require COOP/COEP.`;
  }

  return {
    checkedAt: new Date().toISOString(),
    environment,
    webAssemblySupported,
    webAssemblySimdSupported,
    webWorkerSupported,
    sharedArrayBufferSupported,
    crossOriginIsolated,
    webCryptoDigestSupported,
    indexedDbSupported,
    localStorageSupported,
    hardwareConcurrency,
    webGpuApiPresent,
    webGpuAdapterAvailable: webGpuApiPresent ? null : false,
    webGpuNote: webGpuApiPresent
      ? 'WebGPU API detected; run async capability check to test adapter acquisition.'
      : 'WebGPU API (navigator.gpu) is not exposed in this browser/runtime.',
    multiThreadWasmReady,
    multiThreadBlocker,
  };
}

export async function probeRuntimeCapabilities(): Promise<RuntimeCapabilitiesSnapshot> {
  const base = probeRuntimeCapabilitiesSync();
  const gpu = await probeWebGpu();
  return {
    ...base,
    checkedAt: new Date().toISOString(),
    webGpuApiPresent: gpu.apiPresent,
    webGpuAdapterAvailable: gpu.adapterAvailable,
    webGpuNote: gpu.note,
  };
}
