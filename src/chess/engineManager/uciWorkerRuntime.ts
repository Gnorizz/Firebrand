/**
 * FIREBRAND Stage 7 — External UCI Web Worker Runtime Launcher.
 *
 * Wraps validated, user-imported engine binaries inside an isolated dedicated
 * Web Worker connected to Stage 5's `UciEngineAdapter` / `UciTransportLike`.
 *
 * Security & lifecycle invariants:
 * - Never executes code on the main thread (no eval, new Function, or <script>).
 * - Creates Blob URLs only inside this dedicated worker launcher and revokes
 *   every Blob URL immediately on close, error, or timeout.
 * - Guarantees zero orphaned workers when initialization fails or times out.
 * - Surfaces honest transport errors when no compatible worker runtime exists.
 */

import {
  UciEngineAdapter,
  createWorkerUciTransport,
  type UciTransportLike,
} from '../arena/uci/uciAdapter';
import type {EngineCapability} from '../arena/arenaTypes';
import type {AssetRole, UciOptionValue} from './engineManagerTypes';

export interface ExternalEngineLaunchAssets {
  readonly engineId: string;
  readonly engineName: string;
  readonly assetsByRole: ReadonlyMap<AssetRole, {readonly fileName: string; readonly bytes: Uint8Array; readonly mimeType: string}>;
  readonly capabilities: EngineCapability;
  readonly initialOptions?: Readonly<Record<string, UciOptionValue>>;
  readonly initTimeoutMs?: number;
  readonly readyTimeoutMs?: number;
}

export type UciTransportFactory = (
  assets: ExternalEngineLaunchAssets,
) => Promise<UciTransportLike>;

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

/**
 * Upstream `stockfish.js` single-threaded Web Worker builds read the WASM URL
 * from `self.location.hash.substr(1).split(",")[0]` (URL-encoded), whereas
 * custom wrappers/test loaders may use `URLSearchParams` (`#wasm=...`).
 */
export function usesStockfishCommaHash(jsBytes: Uint8Array): boolean {
  try {
    const tailSlice =
      jsBytes.byteLength > 8192
        ? jsBytes.subarray(jsBytes.byteLength - 8192)
        : jsBytes;
    const tailText = new TextDecoder('utf-8', {fatal: false}).decode(tailSlice);
    return /location\.hash\.substr\(1\)\.split\(\s*["'],["']\s*\)/.test(tailText);
  } catch {
    return false;
  }
}

/**
 * Default browser transport launcher for an imported UCI Web Worker JS loader
 * (plus optional paired WASM/network Blob URLs passed via URL hash fragment).
 */
export async function createBrowserBlobUciTransport(
  assets: ExternalEngineLaunchAssets,
): Promise<UciTransportLike> {
  if (typeof Worker === 'undefined') {
    throw new Error('Web Workers are not supported in this environment.');
  }
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('URL.createObjectURL is unavailable for launching a worker bundle.');
  }

  const jsAsset = assets.assetsByRole.get('js_loader');
  if (!jsAsset) {
    throw new Error(
      `Missing required worker JS loader asset for "${assets.engineName}".`,
    );
  }

  const createdUrls: string[] = [];
  const revokeAll = () => {
    while (createdUrls.length > 0) {
      const url = createdUrls.pop();
      if (url) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke failures
        }
      }
    }
  };

  try {
    const jsBlob = new Blob([toArrayBuffer(jsAsset.bytes)], {
      type: 'application/javascript',
    });
    const jsUrl = URL.createObjectURL(jsBlob);
    createdUrls.push(jsUrl);

    const wasmAsset = assets.assetsByRole.get('wasm_binary');
    const nnueAsset = assets.assetsByRole.get('nnue_network');
    const onnxAsset = assets.assetsByRole.get('onnx_model');
    const weightsAsset = assets.assetsByRole.get('weights_pb');

    let wasmUrl: string | undefined;
    if (wasmAsset) {
      const wasmBlob = new Blob([toArrayBuffer(wasmAsset.bytes)], {
        type: 'application/wasm',
      });
      wasmUrl = URL.createObjectURL(wasmBlob);
      createdUrls.push(wasmUrl);
    }

    let hashString = '';
    if (
      wasmUrl &&
      !nnueAsset &&
      !onnxAsset &&
      !weightsAsset &&
      usesStockfishCommaHash(jsAsset.bytes)
    ) {
      hashString = encodeURIComponent(wasmUrl);
    } else {
      const hashParams = new URLSearchParams();
      if (wasmUrl) {
        hashParams.set('wasm', wasmUrl);
      }

      if (nnueAsset) {
        const nnueBlob = new Blob([toArrayBuffer(nnueAsset.bytes)], {
          type: 'application/octet-stream',
        });
        const nnueUrl = URL.createObjectURL(nnueBlob);
        createdUrls.push(nnueUrl);
        hashParams.set('nnue', nnueUrl);
      }

      if (onnxAsset) {
        const onnxBlob = new Blob([toArrayBuffer(onnxAsset.bytes)], {
          type: 'application/octet-stream',
        });
        const onnxUrl = URL.createObjectURL(onnxBlob);
        createdUrls.push(onnxUrl);
        hashParams.set('onnx', onnxUrl);
      }

      if (weightsAsset) {
        const weightsBlob = new Blob([toArrayBuffer(weightsAsset.bytes)], {
          type: 'application/octet-stream',
        });
        const weightsUrl = URL.createObjectURL(weightsBlob);
        createdUrls.push(weightsUrl);
        hashParams.set('weights', weightsUrl);
      }

      hashString = hashParams.toString();
    }

    const workerUrl = hashString ? `${jsUrl}#${hashString}` : jsUrl;

    const worker = new Worker(workerUrl, {
      name: `firebrand-uci-${assets.engineId}`,
    });

    const baseTransport = createWorkerUciTransport(worker);
    let closed = false;

    return {
      send(command: string) {
        if (closed) return;
        baseTransport.send(command);
      },
      onLine(listener: (line: string) => void) {
        return baseTransport.onLine(listener);
      },
      onError(listener: (message: string) => void) {
        return baseTransport.onError((msg) => {
          listener(msg);
        });
      },
      close() {
        if (closed) return;
        closed = true;
        try {
          baseTransport.close();
        } finally {
          revokeAll();
        }
      },
    };
  } catch (err) {
    revokeAll();
    throw err instanceof Error
      ? err
      : new Error('Failed to start external UCI Web Worker.');
  }
}

export function createManagedUciAdapter(params: {
  readonly id: string;
  readonly fallbackName: string;
  readonly fallbackVersion: string;
  readonly capabilities: EngineCapability;
  readonly transport: UciTransportLike;
  readonly initialOptions?: Readonly<Record<string, UciOptionValue>>;
  readonly initTimeoutMs?: number;
  readonly readyTimeoutMs?: number;
}): UciEngineAdapter {
  return new UciEngineAdapter({
    id: params.id,
    fallbackName: params.fallbackName,
    fallbackVersion: params.fallbackVersion,
    capabilities: params.capabilities,
    transport: params.transport,
    initialOptions: params.initialOptions,
    initTimeoutMs: params.initTimeoutMs ?? 15_000,
    readyTimeoutMs: params.readyTimeoutMs ?? 15_000,
  });
}

export function parseDetectedVersionFromIdName(idName?: string): string | undefined {
  if (!idName) return undefined;
  const trimmed = idName.trim();
  if (!trimmed) return undefined;
  const match = /\b(\d+(?:\.\d+)+(?:[-+._a-zA-Z0-9]*)?|\d{2,4}(?:\.\d+)?)\b/.exec(
    trimmed,
  );
  return match ? match[1] : undefined;
}
